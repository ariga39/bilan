import { isWeeklyWindow, QUOTA_RANGES } from "@bilan/shared";
import type {
  QuotaHistoryResponse,
  QuotaHistorySeries,
  QuotaHistoryWindow,
  QuotaRange,
  QuotaReset,
  QuotaSeriesIdentity,
  WeeklyQuotaCycle,
  WeeklyQuotaResponse,
  WeeklyQuotaSeries,
} from "@bilan/shared";
import { ChartColumn, ChartNoAxesCombined, History } from "lucide-react";
import { useState } from "react";

import { DashboardPending, SectionLabel } from "@/components/dashboard-shell";
import {
  RemainingChart,
  WeeklyValueChart,
  formatPercent,
  impliedValue,
  observedValue,
  resetLabel,
} from "@/components/quota-charts";
import { TimezoneSelect } from "@/components/timezone-select";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  PILL_BUTTON_ACTIVE,
  PILL_BUTTON_BASE,
  PILL_BUTTON_IDLE,
  PILL_GROUP_CLASS,
} from "@/components/usage-section";
import { cn } from "@/lib/utils";
import type { QuotasSearch } from "../search";

const TABLE =
  "w-full text-left text-xs [&_td]:px-3 [&_td]:py-2.5 [&_th]:px-3 [&_th]:py-2 [&_th]:font-semibold [&_tbody_tr]:border-t [&_tbody_tr]:border-starlight-gold/15 [&_thead]:text-muted-foreground";
const TIME = "whitespace-nowrap font-mono text-[11px]";
const STATUS: Record<WeeklyQuotaCycle["status"], string> = {
  insufficient_sample: "Insufficient sample",
  incomplete_pricing: "Incomplete pricing",
  partial: "Partial",
  ok: "Priced",
};

function SelectPills<T extends string>({
  label,
  values,
  current,
  onChange,
}: {
  label: string;
  values: ReadonlyArray<T>;
  current: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      aria-label={label}
      role="group"
      className={cn(PILL_GROUP_CLASS, "h-auto min-h-8 flex-wrap gap-y-1")}
    >
      {values.map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={current === value}
          className={cn(
            PILL_BUTTON_BASE,
            "whitespace-nowrap",
            current === value ? PILL_BUTTON_ACTIVE : PILL_BUTTON_IDLE,
          )}
          onClick={() => onChange(value)}
        >
          {value}
        </button>
      ))}
    </div>
  );
}

function seriesKey(series: QuotaSeriesIdentity) {
  return JSON.stringify([series.source, series.account, series.bucket_id, series.slot]);
}

function windowName(slot: string) {
  if (["weekly", "7d", "gemini-weekly", "3p-weekly"].includes(slot)) {
    return "7d";
  }
  if (["short", "five-hour", "5h"].includes(slot)) {
    return "5h";
  }
  return slot;
}

function CycleCard({ series, timezone }: { series: WeeklyQuotaSeries; timezone: string }) {
  const label =
    series.source === "agy" ? `${series.account} · ${series.bucket_id}` : series.account;
  const latest = series.cycles.at(-1);
  const current = latest?.in_progress ? latest : null;
  const date = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: timezone,
  });
  return (
    <Card className="min-w-0 gap-3 p-4 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="text-sm font-bold text-starlight-parchment">{label}</h3>
        {current && (
          <Badge
            variant="outline"
            aria-label="Current cycle implied weekly value"
            className="border-starlight-gold/40 bg-starlight-gold/10 text-starlight-gold"
          >
            {impliedValue(current)}
          </Badge>
        )}
      </div>
      <WeeklyValueChart cycles={series.cycles} label={label} timezone={timezone} />
      <details className="border-t border-starlight-gold/20 pt-2">
        <summary className="cursor-pointer rounded-sm text-xs font-semibold text-starlight-lilac focus-visible:ring-2 focus-visible:ring-ring">
          Weekly cycles ({series.cycles.length})
        </summary>
        <div
          className="mt-2 overflow-x-auto rounded-md focus-visible:ring-2 focus-visible:ring-ring"
          tabIndex={0}
          role="region"
          aria-label={`${label} weekly cycles`}
        >
          <table className={TABLE}>
            <thead>
              <tr>
                <th scope="col">Cycle</th>
                <th scope="col">Δ used</th>
                <th scope="col">Observed API value</th>
                <th scope="col">Implied weekly value</th>
                <th scope="col">Top models</th>
                <th scope="col">Coverage</th>
              </tr>
            </thead>
            <tbody>
              {[...series.cycles].reverse().map((cycle) => (
                <tr key={cycle.started_at}>
                  <td className="min-w-32">
                    <div>
                      {date.formatRange(Date.parse(cycle.started_at), Date.parse(cycle.ended_at))}
                    </div>
                    {cycle.in_progress && <div className="text-starlight-gold">In progress</div>}
                    {cycle.mid_cycle_resets > 0 && (
                      <Badge variant="outline" className="mt-1 text-starlight-blush">
                        Mid-cycle reset
                        {cycle.mid_cycle_resets > 1 ? ` ×${cycle.mid_cycle_resets}` : ""}
                      </Badge>
                    )}
                  </td>
                  <td className={TIME}>{formatPercent(cycle.used_percent)}</td>
                  <td className={TIME}>{observedValue(cycle.observed_usd)}</td>
                  <td className={cn(TIME, "text-starlight-gold")}>{impliedValue(cycle)}</td>
                  <td className="min-w-36">
                    {cycle.top_models.length
                      ? cycle.top_models.map(({ model, share }) => (
                          <div key={model} className="wrap-anywhere">
                            {model}{" "}
                            <span className="text-muted-foreground">
                              {formatPercent(share * 100)}
                            </span>
                          </div>
                        ))
                      : "—"}
                  </td>
                  <td className="min-w-36">
                    <Badge variant="outline">
                      {STATUS[cycle.status]}
                      {cycle.priced_ratio === null
                        ? ""
                        : ` · ${formatPercent(cycle.priced_ratio * 100)}`}
                    </Badge>
                    {cycle.unpriced_models.length > 0 && (
                      <div className="mt-1 wrap-anywhere text-muted-foreground">
                        Unpriced · {cycle.unpriced_models.join(", ")}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </Card>
  );
}

function AccountHistory({
  account,
  series,
  resets,
  timezone,
  windows,
  shortPending,
  shortError,
  onRequestShort,
}: {
  account: string;
  series: Array<QuotaHistorySeries>;
  resets: Array<QuotaReset>;
  timezone: string;
  windows: Array<QuotaHistoryWindow>;
  shortPending: boolean;
  shortError: boolean;
  onRequestShort: () => void;
}) {
  const [selectedWindow, setWindow] = useState<"7d" | "5h">("7d");
  const window = windows.includes(selectedWindow)
    ? selectedWindow
    : windows.includes("5h")
      ? "5h"
      : "7d";
  const displayed = series.filter((item) =>
    window === "7d"
      ? isWeeklyWindow(item)
      : item.window_duration_mins === 300 ||
        (item.window_duration_mins === null && windowName(item.slot) === "5h"),
  );
  return (
    <Card className="min-w-0 gap-3 p-4 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-starlight-parchment">{account}</h3>
        {windows.includes("7d") && windows.includes("5h") ? (
          <SelectPills
            label={`${account} quota window`}
            values={["7d", "5h"]}
            current={window}
            onChange={(value) => {
              setWindow(value);
              if (value === "5h") {
                onRequestShort();
              }
            }}
          />
        ) : window === "5h" && displayed.length === 0 && !shortPending && !shortError ? (
          <button type="button" className={PILL_BUTTON_BASE} onClick={onRequestShort}>
            Load 5h history
          </button>
        ) : null}
      </div>
      {displayed.length ? (
        displayed.map((item) => {
          const key = seriesKey(item);
          const markers = resets.filter((reset) => seriesKey(reset) === key);
          const label = `${account} · ${item.bucket_id} · ${window}`;
          return (
            <div key={key} className="min-w-0 border-t border-starlight-gold/15 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <h4 className="font-semibold">{item.bucket_id}</h4>
                {markers.length > 0 && (
                  <div className="flex flex-wrap gap-3 text-muted-foreground">
                    {markers.some((reset) => reset.kind === "scheduled_reset") && (
                      <span>
                        <span
                          aria-hidden="true"
                          className="mr-1 inline-block w-3 border-t border-dashed border-starlight-gold align-middle"
                        />
                        Scheduled
                      </span>
                    )}
                    {markers.some((reset) => reset.kind === "mid_cycle_reset") && (
                      <span>
                        <span
                          aria-hidden="true"
                          className="mr-1 inline-block w-3 border-t border-dotted border-starlight-rose align-middle"
                        />
                        Mid-cycle
                      </span>
                    )}
                  </div>
                )}
              </div>
              <RemainingChart series={item} resets={markers} label={label} timezone={timezone} />
            </div>
          );
        })
      ) : (
        <p className="text-xs text-muted-foreground">
          {window === "5h" && shortError
            ? "5h history could not be loaded."
            : window === "5h" && shortPending
              ? "Loading 5h history…"
              : `No ${window} observations.`}
        </p>
      )}
    </Card>
  );
}

export function ResetHistory({
  resets,
  timezone,
  midCycleOnly,
  onFilterChange,
  updating,
  error,
}: {
  resets: Array<QuotaReset>;
  timezone: string;
  midCycleOnly: boolean;
  onFilterChange: (midCycleOnly: boolean) => void;
  updating: boolean;
  error?: boolean;
}) {
  const date = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: timezone,
  });
  const time = (value: string | null) => (value === null ? "—" : date.format(Date.parse(value)));
  return (
    <Card className="gap-2 p-4 sm:px-5" aria-busy={updating}>
      <SelectPills
        label="Reset events"
        values={["All", "Mid-cycle only"]}
        current={midCycleOnly ? "Mid-cycle only" : "All"}
        onChange={(filter) => onFilterChange(filter === "Mid-cycle only")}
      />
      {updating && (
        <p role="status" className="text-xs text-muted-foreground">
          Updating reset history…
        </p>
      )}
      {resets.length ? (
        <div
          className="min-w-0 overflow-x-auto rounded-md focus-visible:ring-2 focus-visible:ring-ring"
          tabIndex={0}
          role="region"
          aria-label="Reset events table"
        >
          <table className={TABLE}>
            <thead>
              <tr>
                <th scope="col">Detected</th>
                <th scope="col">Account &amp; pool</th>
                <th scope="col">Event</th>
                <th scope="col">Remaining</th>
                <th scope="col">Reset time</th>
              </tr>
            </thead>
            <tbody>
              {resets.map((reset) => {
                const key = seriesKey(reset);
                const eventWindow = windowName(reset.slot);
                return (
                  <tr key={`${key}:${reset.detected_at}:${reset.kind}`}>
                    <td className={TIME}>
                      <time
                        dateTime={reset.detected_at}
                        tabIndex={0}
                        title={`${time(reset.window_start)} – ${time(reset.detected_at)}`}
                      >
                        {time(reset.detected_at)}
                      </time>
                    </td>
                    <td className="min-w-36">
                      {reset.account} · {reset.bucket_id} · {eventWindow}
                    </td>
                    <td className="whitespace-nowrap">
                      <Badge
                        variant="outline"
                        className={
                          reset.kind === "scheduled_reset"
                            ? "text-starlight-gold"
                            : "text-starlight-blush"
                        }
                      >
                        {resetLabel(reset)}
                      </Badge>
                    </td>
                    <td className={TIME}>
                      {formatPercent(reset.before_remaining_percent)} →{" "}
                      {formatPercent(reset.after_remaining_percent)}
                    </td>
                    <td className={TIME}>
                      {time(reset.before_resets_at)} → {time(reset.after_resets_at)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : !updating && !error ? (
        <p className="px-2 py-2 text-xs text-muted-foreground">
          No reset events in this selection.
        </p>
      ) : null}
    </Card>
  );
}

export function QuotasDashboard({
  search,
  history,
  weekly,
  shortHistory,
  shortPending,
  shortError,
  onRequestShort,
  resetEvents,
  resetPending,
  resetError,
  midCycleOnly,
  onResetFilterChange,
  refreshError,
  onRangeChange,
  onTimezoneChange,
}: {
  search: QuotasSearch;
  history: QuotaHistoryResponse;
  weekly: WeeklyQuotaResponse;
  shortHistory: QuotaHistoryResponse | undefined;
  shortPending: boolean;
  shortError: boolean;
  onRequestShort: () => void;
  resetEvents: Array<QuotaReset>;
  resetPending: boolean;
  resetError: boolean;
  midCycleOnly: boolean;
  onResetFilterChange: (midCycleOnly: boolean) => void;
  refreshError: boolean;
  onRangeChange: (range: QuotaRange) => void;
  onTimezoneChange: (timezone: string) => void;
}) {
  const [selected, setSelected] = useState("All");
  const accounts = [
    ...new Set(
      [...weekly.series, ...history.available_windows, ...resetEvents].map(
        (series) => series.account,
      ),
    ),
  ].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const account = accounts.includes(selected) ? selected : "All";
  const matchesAccount = (item: { account: string }) =>
    account === "All" || account === item.account;
  const series = [...history.series, ...(shortHistory?.series ?? [])].filter(matchesAccount);
  const available = history.available_windows.filter(matchesAccount);
  const pools = weekly.series.filter(matchesAccount);
  const resets = [...history.resets, ...(shortHistory?.resets ?? [])]
    .filter(matchesAccount)
    .sort((a, b) => Date.parse(b.detected_at) - Date.parse(a.detected_at));

  return (
    <div className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-starlight-gold/25 bg-starlight-void/80 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-display text-base font-semibold text-starlight-parchment">
            Google quotas
          </h2>
          <SelectPills
            label="Quota accounts"
            values={["All", ...accounts]}
            current={account}
            onChange={setSelected}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SelectPills
            label="Quota history range"
            values={QUOTA_RANGES}
            current={search.range}
            onChange={onRangeChange}
          />
          <TimezoneSelect id="quota-timezone" timezone={search.tz} onChange={onTimezoneChange} />
        </div>
      </div>
      {refreshError && (
        <p role="status" className="text-xs text-starlight-gold">
          Quotas refresh failed. Showing cached data.
        </p>
      )}
      <section aria-label="Implied weekly value">
        <SectionLabel icon={ChartColumn} title="Implied weekly value" />
        {pools.length ? (
          <div className="grid gap-3 lg:grid-cols-2">
            {pools.map((pool) => (
              <CycleCard key={seriesKey(pool)} series={pool} timezone={search.tz} />
            ))}
          </div>
        ) : (
          <DashboardPending label="No weekly value samples." />
        )}
      </section>
      <section aria-label="Quota remaining history">
        <SectionLabel icon={ChartNoAxesCombined} title="Quota remaining history" />
        {available.length ? (
          <div className="grid gap-3 lg:grid-cols-2">
            {available.map(({ account: label, windows }) => (
              <AccountHistory
                key={label}
                account={label}
                windows={windows}
                shortPending={shortPending}
                shortError={shortError}
                onRequestShort={onRequestShort}
                series={series.filter((item) => item.account === label)}
                resets={resets}
                timezone={search.tz}
              />
            ))}
          </div>
        ) : (
          <DashboardPending label="No quota observations in this selection." />
        )}
      </section>
      <section aria-label="Reset history">
        <SectionLabel icon={History} title="Reset history" />
        {resetError && (
          <p role="status" className="mb-2 text-xs text-starlight-gold">
            Reset history could not be loaded.
          </p>
        )}
        <ResetHistory
          resets={resetEvents.filter(matchesAccount)}
          timezone={search.tz}
          midCycleOnly={midCycleOnly}
          onFilterChange={onResetFilterChange}
          updating={resetPending}
          error={resetError}
        />
      </section>
    </div>
  );
}
