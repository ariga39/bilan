import { effectiveRemaining, isWeeklyWindow, QUOTA_RANGES } from "@bilan/shared";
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
import {
  AlertTriangle,
  ChartColumn,
  ChartNoAxesCombined,
  ChevronDown,
  Sparkles,
} from "lucide-react";

import {
  Badge,
  Button,
  Card,
  PageHeading,
  QuotaTable,
  RemainingChart,
  SectionLabel,
  SelectPills,
  TimezoneSelect,
  WeeklyValueChart,
  cn,
  formatPercent,
  formatWholeUsd,
  impliedValue,
  resetLabel,
} from "@bilan/ui";

import { subscriptionPlugin } from "../plugins";

const TABLE_ROW =
  "border-t border-starlight-gold/10 transition-colors hover:bg-starlight-violet/10";
const TABLE_CELL = "px-3 py-2.5";
const TIME_CELL = "px-3 py-2.5 whitespace-nowrap font-mono text-[11px] tabular-nums";

const STATUS: Record<WeeklyQuotaInterval["status"], string> = {
  insufficient_sample: "Insufficient sample",
  incomplete_pricing: "Incomplete pricing",
  partial: "Partial",
  ok: "Priced",
};

const STATUS_BADGE_CLASS: Record<WeeklyQuotaInterval["status"], string> = {
  ok: "border-emerald-400/35 bg-emerald-500/12 text-emerald-200",
  partial: "border-amber-400/35 bg-amber-500/12 text-amber-200",
  incomplete_pricing: "border-rose-400/35 bg-rose-500/12 text-rose-200",
  insufficient_sample: "border-starlight-gold/20 bg-starlight-void/60 text-muted-foreground",
};

const PROJECTION_SOURCE: Record<WeeklyQuotaInterval["projection_source"], string> = {
  cycle: "full cycle",
  interval_totals: "audit replay",
  hourly_aligned: "hourly aligned",
  hourly_interior: "hourly interior",
  hourly_fallback: "hourly fallback",
  unavailable: "unavailable",
};

function seriesKey(series: QuotaSeriesIdentity) {
  return JSON.stringify([series.source, series.account, series.bucket_id, series.slot]);
}

function remainingTone(value: number): string {
  if (value <= 15) {
    return "border-rose-400/40 bg-rose-500/15 text-rose-200";
  }
  if (value <= 40) {
    return "border-amber-400/40 bg-amber-500/15 text-amber-200";
  }
  return "border-emerald-400/35 bg-emerald-500/12 text-emerald-200";
}

function latestRemainingPoint(
  series: QuotaHistorySeries,
): { value: number; sampledAt: string } | null {
  const point = series.points.at(-1);
  if (!point) {
    return null;
  }
  const value = effectiveRemaining(point);
  return value === null ? null : { value, sampledAt: point.sampled_at };
}

function averageImpliedUsd(intervals: ReadonlyArray<WeeklyQuotaInterval>): number | null {
  let sum = 0;
  let count = 0;
  for (const interval of intervals) {
    if (!interval.in_progress && interval.status === "ok" && interval.implied_weekly_usd !== null) {
      sum += interval.implied_weekly_usd;
      count += 1;
    }
  }
  return count === 0 ? null : sum / count;
}

function QuotaState({
  label,
  status = false,
  error = false,
}: {
  label: string;
  status?: boolean;
  error?: boolean;
}) {
  return (
    <div
      role={status ? "status" : undefined}
      className={cn(
        "flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed px-4 py-9 text-center",
        error
          ? "border-rose-400/30 bg-rose-500/8 text-rose-200"
          : "border-starlight-gold/20 bg-starlight-abyss/60 text-starlight-parchment",
      )}
    >
      {error ? (
        <AlertTriangle className="size-4 text-rose-300/80" aria-hidden="true" />
      ) : (
        <Sparkles className="size-4 text-starlight-gold/60" aria-hidden="true" />
      )}
      <p className="text-sm font-medium">{label}</p>
    </div>
  );
}

function WeeklyValueCard({ series, timezone }: { series: WeeklyQuotaSeries; timezone: string }) {
  const pooled = subscriptionPlugin(series.source)?.quota.quotaPoolForModel !== undefined;
  const label = pooled ? `${series.account} · ${series.bucket_id}` : series.account;
  const latest = series.cycles.at(-1);
  const current = latest?.in_progress ? latest : null;
  const headline = current ?? latest ?? null;
  const completedAvg = averageImpliedUsd(series.cycles);
  const date = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: timezone,
  });

  return (
    <Card className="relative min-w-0 gap-3.5 overflow-hidden p-4 sm:p-5">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-starlight-gold/45 to-transparent"
      />
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-bold tracking-wide text-starlight-parchment">
            {label}
          </h3>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {series.cycles.length} reset-bounded{" "}
            {series.cycles.length === 1 ? "interval" : "intervals"}
          </p>
        </div>
        {current && (
          <div className="flex flex-col items-end gap-1">
            <Badge
              variant="outline"
              aria-label="Current interval implied weekly value"
              className="border-starlight-gold/45 bg-starlight-gold/12 font-mono text-starlight-gold"
            >
              {impliedValue(current)}
            </Badge>
            {!current.projection_complete && current.projection_basis_percent !== null && (
              <p className="text-[10px] text-muted-foreground">
                Basis {formatPercent(current.projection_basis_percent)} ·{" "}
                {PROJECTION_SOURCE[current.projection_source]}
              </p>
            )}
          </div>
        )}
      </div>

      {headline ? (
        <div className="grid grid-cols-3 gap-2 rounded-xl border border-starlight-gold/15 bg-starlight-abyss/65 p-2.5 text-xs">
          <div className="min-w-0">
            <p className="truncate text-[10px] uppercase tracking-wider text-muted-foreground">
              Observed API
            </p>
            <p className="mt-0.5 truncate font-mono text-sm font-medium tabular-nums text-starlight-parchment">
              {formatWholeUsd(headline.observed_usd)}
            </p>
          </div>
          <div className="min-w-0 border-l border-starlight-gold/12 pl-2 sm:pl-2.5">
            <p className="truncate text-[10px] uppercase tracking-wider text-muted-foreground">
              Quota used
            </p>
            <p className="mt-0.5 truncate font-mono text-sm font-medium tabular-nums text-starlight-parchment">
              {formatPercent(headline.used_percent)}
            </p>
          </div>
          <div className="min-w-0 border-l border-starlight-gold/12 pl-2 sm:pl-2.5">
            <p className="truncate text-[10px] uppercase tracking-wider text-muted-foreground">
              {completedAvg !== null ? "Priced avg" : "Coverage"}
            </p>
            {completedAvg !== null ? (
              <p className="mt-0.5 truncate font-mono text-sm font-medium tabular-nums text-starlight-lilac">
                {formatWholeUsd(completedAvg)}
              </p>
            ) : (
              <p className="mt-0.5 truncate text-xs font-medium text-muted-foreground">
                {STATUS[headline.status]}
              </p>
            )}
          </div>
        </div>
      ) : null}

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
                <td className={cn(TABLE_CELL, "min-w-36")}>
                  <div className="text-starlight-parchment/95">
                    {date.formatRange(
                      Date.parse(interval.started_at),
                      Date.parse(interval.ended_at),
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {interval.in_progress && (
                      <Badge
                        variant="outline"
                        className="border-starlight-gold/40 bg-starlight-gold/10 px-1.5 py-0 text-[10px] text-starlight-gold"
                      >
                        In progress
                      </Badge>
                    )}
                    {interval.started_by_reset?.kind === "mid_cycle_reset" && (
                      <Badge
                        variant="outline"
                        className="border-rose-400/35 bg-rose-500/12 px-1.5 py-0 text-[10px] text-starlight-blush"
                      >
                        {resetLabel(interval.started_by_reset)}
                      </Badge>
                    )}
                  </div>
                </td>
                <td className={TIME_CELL}>{formatPercent(interval.used_percent)}</td>
                <td className={TIME_CELL}>{formatWholeUsd(interval.observed_usd)}</td>
                <td className={cn(TIME_CELL, "font-semibold text-starlight-gold")}>
                  {impliedValue(interval)}
                </td>
                <td className={cn(TABLE_CELL, "min-w-36")}>
                  {interval.top_models.length
                    ? interval.top_models.map(({ model, share }) => (
                        <div key={model} className="wrap-anywhere leading-snug">
                          <span className="text-starlight-parchment/90">{model}</span>{" "}
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {formatPercent(share * 100)}
                          </span>
                        </div>
                      ))
                    : "—"}
                </td>
                <td className={cn(TABLE_CELL, "min-w-36")}>
                  <Badge variant="outline" className={STATUS_BADGE_CLASS[interval.status]}>
                    {STATUS[interval.status]}
                    {interval.priced_ratio === null
                      ? ""
                      : ` · ${formatPercent(interval.priced_ratio * 100)}`}
                  </Badge>
                  {interval.unpriced_models.length > 0 && (
                    <div className="mt-1 wrap-anywhere text-[11px] text-muted-foreground">
                      Unpriced · {interval.unpriced_models.join(", ")}
                    </div>
                  )}
                  {!interval.projection_complete && interval.projection_basis_percent !== null && (
                    <div className="mt-1 text-[11px] text-muted-foreground">
                      Basis {formatPercent(interval.projection_basis_percent)} ·{" "}
                      {PROJECTION_SOURCE[interval.projection_source]}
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
  const sampledTime = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: timezone,
  });
  return (
    <Card className="relative min-w-0 gap-3.5 overflow-hidden p-4 sm:p-5">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-starlight-periwinkle/45 to-transparent"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-mono text-sm font-bold text-starlight-parchment">{account}</h3>
        <Badge
          variant="outline"
          className="border-starlight-gold/25 bg-starlight-void/65 text-[10px] uppercase tracking-wider text-muted-foreground"
        >
          {window} · {series.length} {series.length === 1 ? "pool" : "pools"}
        </Badge>
      </div>
      <div className="space-y-4">
        {series.map((item) => {
          const key = seriesKey(item);
          const weekly = isWeeklyWindow(item);
          const markers = weekly ? resets.filter((reset) => seriesKey(reset) === key) : [];
          const label = `${account} · ${item.bucket_id} · ${window}`;
          const latestRemaining = latestRemainingPoint(item);
          return (
            <div key={key} className="min-w-0 space-y-2 border-t border-starlight-gold/15 pt-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  <h4 className="truncate font-semibold text-starlight-parchment/95">
                    {item.bucket_id}
                  </h4>
                  {latestRemaining !== null && (
                    <Badge
                      variant="outline"
                      title={`Sampled ${sampledTime.format(Date.parse(latestRemaining.sampledAt))}`}
                      className={cn(
                        "px-1.5 py-0 font-mono text-[10px] tabular-nums",
                        remainingTone(latestRemaining.value),
                      )}
                    >
                      {formatPercent(latestRemaining.value)} left
                      <span className="font-sans font-normal text-muted-foreground">
                        {" · "}
                        {sampledTime.format(Date.parse(latestRemaining.sampledAt))}
                      </span>
                    </Badge>
                  )}
                </div>
                {markers.length > 0 && (
                  <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
                    {markers.some((reset) => reset.kind === "scheduled_reset") && (
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="inline-block w-3 border-t border-dashed border-starlight-gold"
                        />
                        Scheduled
                      </span>
                    )}
                    {markers.some((reset) => reset.kind === "mid_cycle_reset") && (
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="inline-block w-3 border-t border-dotted border-starlight-rose"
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
      </div>
    </Card>
  );
}

function deadlineEvidence(reset: QuotaReset, time: (value: string | null) => string) {
  if (reset.kind !== "mid_cycle_reset" || (reset.source !== "agy" && reset.source !== "codex")) {
    return null;
  }
  const first = reset.first_consumption;
  const deadline = first ? first.resets_at : reset.after_resets_at;
  if (!reset.before_resets_at || !deadline) {
    return "Deadline unavailable";
  }
  const shift = Date.parse(deadline) - Date.parse(reset.before_resets_at);
  const change =
    shift === 0 ? "Same deadline" : shift > 0 ? "Deadline moved later" : "Deadline moved earlier";
  if (first) {
    return (
      <span title={`First observed use · ${time(first.sampled_at)}`}>
        {change} at first use{shift !== 0 && ` · ${time(deadline)}`}
      </span>
    );
  }
  return first === null ? `${change} · awaiting use` : change;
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
  const midCycleCount = resets.filter((reset) => reset.kind === "mid_cycle_reset").length;

  return (
    <Card className="gap-3.5 p-4 sm:p-5" aria-busy={updating}>
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <SelectPills
          label="Reset events"
          values={["All", "Mid-cycle only"]}
          current={midCycleOnly ? "Mid-cycle only" : "All"}
          onChange={(filter) => onFilterChange(filter === "Mid-cycle only")}
        />
        {!updating && resets.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>
              {resets.length} {resets.length === 1 ? "event" : "events"}
            </span>
            {midCycleCount > 0 && (
              <Badge
                variant="outline"
                className="border-rose-400/35 bg-rose-500/12 px-2 py-0 text-[10px] text-starlight-blush"
              >
                {midCycleCount} mid-cycle
              </Badge>
            )}
          </div>
        )}
      </div>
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
            const evidence = deadlineEvidence(reset, time);
            return (
              <tr key={`${key}:${reset.detected_at}:${reset.kind}`} className={TABLE_ROW}>
                <td className={TIME_CELL}>
                  <time
                    dateTime={reset.detected_at}
                    title={`${time(reset.window_start)} – ${time(reset.detected_at)}`}
                    className="text-starlight-parchment/90"
                  >
                    {time(reset.detected_at)}
                  </time>
                </td>
                <td className={cn(TABLE_CELL, "min-w-40")}>
                  <span className="font-mono text-xs font-medium text-starlight-lilac">
                    {reset.account}
                  </span>
                  <span className="mx-1.5 text-muted-foreground">·</span>
                  <span className="text-starlight-parchment/90">{reset.bucket_id}</span>
                  <span className="mx-1.5 text-muted-foreground">·</span>
                  <span className="rounded-md border border-starlight-gold/20 bg-starlight-void/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                    7d
                  </span>
                </td>
                <td className={cn(TABLE_CELL, "whitespace-nowrap")}>
                  <Badge
                    variant="outline"
                    className={
                      reset.kind === "scheduled_reset"
                        ? "border-starlight-gold/35 bg-starlight-gold/10 text-starlight-gold"
                        : "border-rose-400/35 bg-rose-500/12 text-starlight-blush"
                    }
                  >
                    {resetLabel(reset)}
                  </Badge>
                </td>
                <td className={TIME_CELL}>
                  <span className="text-muted-foreground">
                    {formatPercent(reset.before_remaining_percent)}
                  </span>
                  <span className="mx-1 text-starlight-gold/60">→</span>
                  <span className="font-semibold text-starlight-parchment">
                    {formatPercent(reset.after_remaining_percent)}
                  </span>
                </td>
                <td className={TIME_CELL}>
                  <span className="text-muted-foreground">{time(reset.before_resets_at)}</span>
                  <span className="mx-1 text-starlight-gold/60">→</span>
                  <span className="text-starlight-parchment/90">{time(reset.after_resets_at)}</span>
                  {evidence && (
                    <span className="block text-xs text-muted-foreground">{evidence}</span>
                  )}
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
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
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
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-amber-400/35 bg-amber-500/12 px-3.5 py-2.5 text-xs text-amber-200"
        >
          <AlertTriangle className="size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
          <span>Quotas refresh failed. Showing cached data.</span>
        </div>
      )}

      {showWeekly && (
        <section aria-label="Implied weekly value" className="min-w-0">
          <SectionLabel icon={ChartColumn} title="Implied weekly value" />
          {pools.length ? (
            <div className={cn("grid gap-4", pools.length > 1 && "lg:grid-cols-2")}>
              {pools.map((pool) => (
                <WeeklyValueCard key={seriesKey(pool)} series={pool} timezone={timezone} />
              ))}
            </div>
          ) : (
            <QuotaState
              status={weeklyPending || weeklyError}
              error={weeklyError}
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

      <section aria-label="Quota remaining history" className="min-w-0">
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
          <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-starlight-gold/20 bg-starlight-abyss/60 px-4 py-8 text-center">
            <p className="text-xs text-muted-foreground">
              Only short-window (5h) samples are available for this selection.
            </p>
            <Button variant="outline" size="sm" onClick={() => onWindowChange("5h")}>
              Load 5h history
            </Button>
          </div>
        ) : activeWindow && chartAccounts.length ? (
          <div className={cn("grid gap-4", chartAccounts.length > 1 && "lg:grid-cols-2")}>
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
            error={historyError}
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
