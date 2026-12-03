import { quotaHistoryWindowLabel, QUOTA_RANGES, subscriptionPlugin } from "@bilan/shared";
import type {
  QuotaHistoryResponse,
  QuotaHistorySeries,
  QuotaHistoryWindow,
  QuotaRange,
  QuotaReset,
  QuotaSeriesIdentity,
  WeeklyQuotaInterval,
  WeeklyQuotaResponse,
  WeeklyQuotaSeries,
} from "@bilan/shared";
import { ChartColumn, ChartNoAxesCombined, ChevronDown } from "lucide-react";

import { PageHeading, SectionLabel } from "@/components/dashboard-shell";
import {
  RemainingChart,
  WeeklyValueChart,
  formatPercent,
  impliedValue,
  resetLabel,
} from "@/components/quota-charts";
import { QuotaTable } from "@/components/quota-table";
import { TimezoneSelect } from "@/components/timezone-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { SelectPills } from "@/components/ui/select-pills";
import { formatWholeUsd } from "@/lib/format";
import { cn } from "@/lib/utils";

const TABLE_ROW =
  "border-t border-starlight-gold/10 transition-colors hover:bg-starlight-violet/10";
const TABLE_CELL = "px-3 py-2";
const TIME_CELL = "px-3 py-2 whitespace-nowrap font-mono text-[11px]";
const STATUS: Record<WeeklyQuotaInterval["status"], string> = {
  insufficient_sample: "Insufficient sample",
  incomplete_pricing: "Incomplete pricing",
  partial: "Partial",
  ok: "Priced",
};

function seriesKey(series: QuotaSeriesIdentity) {
  return JSON.stringify([series.source, series.account, series.bucket_id, series.slot]);
}

function QuotaState({ label, status = false }: { label: string; status?: boolean }) {
  return (
    <div
      role={status ? "status" : undefined}
      className="rounded-xl border border-dashed border-starlight-gold/20 bg-starlight-abyss/60 px-4 py-8 text-center"
    >
      <p className="font-medium text-starlight-parchment">{label}</p>
    </div>
  );
}

function WeeklyValueCard({ series, timezone }: { series: WeeklyQuotaSeries; timezone: string }) {
  const pooled = subscriptionPlugin(series.source)?.quota.quotaPoolForModel !== undefined;
  const label = pooled ? `${series.account} · ${series.bucket_id}` : series.account;
  const latest = series.cycles.at(-1);
  const current = latest?.in_progress ? latest : null;
  const date = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: timezone,
  });
  return (
    <Card className="min-w-0 gap-3 p-4 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="text-sm font-bold text-starlight-parchment">{label}</h3>
        {current && (
          <Badge
            variant="outline"
            aria-label="Current interval implied weekly value"
            className="border-starlight-gold/40 bg-starlight-gold/10 text-starlight-gold"
          >
            {impliedValue(current)}
          </Badge>
        )}
      </div>
      <WeeklyValueChart intervals={series.cycles} label={label} timezone={timezone} />
      <details className="group rounded-xl border border-starlight-gold/15 bg-starlight-abyss/65 text-xs">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 font-medium text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
          <span>Valuation intervals ({series.cycles.length})</span>
          <ChevronDown
            aria-hidden="true"
            className="size-3.5 text-starlight-gold/70 transition-transform duration-200 group-open:rotate-180"
          />
        </summary>
        <div className="border-t border-starlight-gold/12 p-2.5">
          <QuotaTable
            label={`${label} valuation intervals`}
            columns={[
              "Observed interval",
              "Δ used",
              "Observed API value",
              "Implied weekly value",
              "Top models",
              "Coverage",
            ]}
          >
            {[...series.cycles].reverse().map((interval) => (
              <tr key={interval.started_at} className={TABLE_ROW}>
                <td className={cn(TABLE_CELL, "min-w-32")}>
                  <div>
                    {date.formatRange(
                      Date.parse(interval.started_at),
                      Date.parse(interval.ended_at),
                    )}
                  </div>
                  {interval.in_progress && <div className="text-starlight-gold">In progress</div>}
                  {interval.started_by_reset?.kind === "mid_cycle_reset" && (
                    <Badge variant="outline" className="mt-1 text-starlight-blush">
                      {resetLabel(interval.started_by_reset)}
                    </Badge>
                  )}
                </td>
                <td className={TIME_CELL}>{formatPercent(interval.used_percent)}</td>
                <td className={TIME_CELL}>{formatWholeUsd(interval.observed_usd)}</td>
                <td className={cn(TIME_CELL, "text-starlight-gold")}>{impliedValue(interval)}</td>
                <td className={cn(TABLE_CELL, "min-w-36")}>
                  {interval.top_models.length
                    ? interval.top_models.map(({ model, share }) => (
                        <div key={model} className="wrap-anywhere">
                          {model}{" "}
                          <span className="text-muted-foreground">
                            {formatPercent(share * 100)}
                          </span>
                        </div>
                      ))
                    : "—"}
                </td>
                <td className={cn(TABLE_CELL, "min-w-36")}>
                  <Badge variant="outline">
                    {STATUS[interval.status]}
                    {interval.priced_ratio === null
                      ? ""
                      : ` · ${formatPercent(interval.priced_ratio * 100)}`}
                  </Badge>
                  {interval.unpriced_models.length > 0 && (
                    <div className="mt-1 wrap-anywhere text-muted-foreground">
                      Unpriced · {interval.unpriced_models.join(", ")}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </QuotaTable>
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
  window,
}: {
  account: string;
  series: Array<QuotaHistorySeries>;
  resets: Array<QuotaReset>;
  timezone: string;
  window: QuotaHistoryWindow;
}) {
  return (
    <Card className="min-w-0 gap-3 p-4 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-starlight-parchment">{account}</h3>
      </div>
      {series.map((item) => {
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
      })}
    </Card>
  );
}

export function ResetHistory({
  resets,
  timezone,
  midCycleOnly,
  onFilterChange,
  updating,
}: {
  resets: Array<QuotaReset>;
  timezone: string;
  midCycleOnly: boolean;
  onFilterChange: (midCycleOnly: boolean) => void;
  updating: boolean;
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
        <QuotaTable
          label="Reset events table"
          columns={["Detected", "Account & pool", "Event", "Remaining", "Reset time"]}
        >
          {resets.map((reset) => {
            const key = seriesKey(reset);
            const eventWindow = quotaHistoryWindowLabel(reset.slot);
            return (
              <tr key={`${key}:${reset.detected_at}:${reset.kind}`} className={TABLE_ROW}>
                <td className={TIME_CELL}>
                  <time
                    dateTime={reset.detected_at}
                    title={`${time(reset.window_start)} – ${time(reset.detected_at)}`}
                  >
                    {time(reset.detected_at)}
                  </time>
                </td>
                <td className={cn(TABLE_CELL, "min-w-36")}>
                  {reset.account} · {reset.bucket_id} · {eventWindow}
                </td>
                <td className={cn(TABLE_CELL, "whitespace-nowrap")}>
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
                <td className={TIME_CELL}>
                  {formatPercent(reset.before_remaining_percent)} →{" "}
                  {formatPercent(reset.after_remaining_percent)}
                </td>
                <td className={TIME_CELL}>
                  {time(reset.before_resets_at)} → {time(reset.after_resets_at)}
                </td>
              </tr>
            );
          })}
        </QuotaTable>
      ) : !updating ? (
        <QuotaState label="No reset events" />
      ) : null}
    </Card>
  );
}

export function QuotasDashboard({
  range,
  timezone,
  activeWindow,
  onWindowChange,
  windowOptions,
  account,
  accounts,
  onAccountChange,
  history,
  historyPending,
  historyError,
  weekly,
  showWeekly,
  weeklyPending,
  weeklyError,
  onRangeChange,
  onTimezoneChange,
}: {
  range: QuotaRange;
  timezone: string;
  activeWindow: QuotaHistoryWindow | undefined;
  onWindowChange: (window: QuotaHistoryWindow) => void;
  windowOptions: ReadonlyArray<QuotaHistoryWindow>;
  account: string;
  accounts: ReadonlyArray<string>;
  onAccountChange: (account: string) => void;
  history: QuotaHistoryResponse | undefined;
  historyPending: boolean;
  historyError: boolean;
  weekly: WeeklyQuotaResponse | undefined;
  showWeekly: boolean;
  weeklyPending: boolean;
  weeklyError: boolean;
  onRangeChange: (range: QuotaRange) => void;
  onTimezoneChange: (timezone: string) => void;
}) {
  const matchesAccount = (item: { account: string }) =>
    account === "All" || account === item.account;
  const series = (history?.series ?? []).filter(matchesAccount);
  const chartAccounts = [...new Set(series.map((item) => item.account))];
  const pools = (weekly?.series ?? []).filter(matchesAccount);
  const canLoadShortHistory =
    activeWindow === undefined && windowOptions.length === 1 && windowOptions[0] === "5h";

  return (
    <div className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-starlight-gold/22 bg-starlight-void/80 px-4 py-3 backdrop-blur-md">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <PageHeading icon={ChartNoAxesCombined} title="Quotas" />
          {accounts.length > 0 && (
            <SelectPills
              label="Quota accounts"
              values={["All", ...accounts]}
              current={account}
              onChange={onAccountChange}
            />
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SelectPills
            label="Quota history range"
            values={QUOTA_RANGES}
            current={range}
            onChange={onRangeChange}
          />
          <TimezoneSelect id="quota-timezone" timezone={timezone} onChange={onTimezoneChange} />
        </div>
      </div>
      {((historyError && history) || (weeklyError && weekly)) && (
        <p role="status" className="text-xs text-starlight-gold">
          Quotas refresh failed. Showing cached data.
        </p>
      )}
      {showWeekly && (
        <section aria-label="Implied weekly value">
          <SectionLabel icon={ChartColumn} title="Implied weekly value" />
          {pools.length ? (
            <div className="grid gap-3 lg:grid-cols-2">
              {pools.map((pool) => (
                <WeeklyValueCard key={seriesKey(pool)} series={pool} timezone={timezone} />
              ))}
            </div>
          ) : (
            <QuotaState
              status={weeklyPending || weeklyError}
              label={
                weeklyError
                  ? "Weekly values could not be loaded."
                  : weeklyPending
                    ? "Loading weekly values…"
                    : "No weekly values"
              }
            />
          )}
        </section>
      )}
      <section aria-label="Quota remaining history">
        <SectionLabel
          icon={ChartNoAxesCombined}
          title="Quota remaining history"
          meta={
            windowOptions.length > 1 && activeWindow ? (
              <SelectPills
                label="Quota window"
                values={windowOptions}
                current={activeWindow}
                onChange={onWindowChange}
              />
            ) : (
              activeWindow
            )
          }
        />
        {canLoadShortHistory ? (
          <Button variant="outline" size="sm" onClick={() => onWindowChange("5h")}>
            Load 5h history
          </Button>
        ) : activeWindow && chartAccounts.length ? (
          <div className="grid gap-3 lg:grid-cols-2">
            {chartAccounts.map((label) => (
              <AccountHistory
                key={label}
                account={label}
                window={activeWindow}
                series={series.filter((item) => item.account === label)}
                resets={history?.resets ?? []}
                timezone={timezone}
              />
            ))}
          </div>
        ) : (
          <QuotaState
            status={historyPending || historyError}
            label={
              historyError
                ? "Quota history could not be loaded."
                : historyPending
                  ? `Loading ${activeWindow} history…`
                  : "No quota history"
            }
          />
        )}
      </section>
    </div>
  );
}
