import { effectiveRemaining, isWeeklyWindow } from "@bilan/shared";
import type { QuotaHistorySeries, QuotaReset, WeeklyQuotaInterval } from "@bilan/shared";
import { useId } from "react";
import {
  Area,
  AreaChart,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { formatWholeUsd } from "../lib/format";

const TICKS = { fontSize: 11, fill: "var(--muted-foreground)" };
const TOOLTIP =
  "rounded-xl border border-starlight-gold/30 bg-starlight-night/95 p-3 text-xs text-starlight-parchment shadow-[0_12px_32px_-8px_rgba(12,8,30,0.9)] backdrop-blur-md";
const percent = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

const INTERVAL_STATUS_LABEL: Record<WeeklyQuotaInterval["status"], string> = {
  insufficient_sample: "Insufficient sample",
  incomplete_pricing: "Incomplete pricing",
  partial: "Partial coverage",
  ok: "Priced",
};

export const formatPercent = (value: number | null) =>
  value === null ? "—" : `${percent.format(value)}%`;
export function impliedValue(interval: WeeklyQuotaInterval): string {
  const value = interval.implied_weekly_usd;
  if (interval.status === "partial" && value !== null) {
    return `≥${formatWholeUsd(Math.floor(value))} (partial)`;
  }
  return formatWholeUsd(value);
}

export function resetLabel(reset: Pick<QuotaReset, "kind" | "reset_scope">): string {
  if (reset.kind === "scheduled_reset") {
    return "Scheduled";
  }
  return reset.reset_scope === "full" ? "Mid-cycle reset" : "Mid-cycle refill";
}

export function WeeklyValueChart({
  intervals,
  timezone,
  label,
}: {
  intervals: Array<WeeklyQuotaInterval>;
  timezone: string;
  label: string;
}) {
  const gradientId = useId().replaceAll(":", "");
  const date = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: timezone,
  });
  const dateTime = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: timezone,
  });
  return (
    <div role="group" aria-label={`${label} weekly value chart`} className="h-48 min-w-0">
      <ResponsiveContainer initialDimension={{ width: 300, height: 192 }}>
        <ComposedChart data={intervals} margin={{ right: 10, top: 10, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={`weekly-bar-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--starlight-violet)" stopOpacity={0.78} />
              <stop offset="100%" stopColor="var(--starlight-arcane)" stopOpacity={0.22} />
            </linearGradient>
            <linearGradient id={`weekly-bar-live-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--starlight-lilac)" stopOpacity={0.34} />
              <stop offset="100%" stopColor="var(--starlight-violet)" stopOpacity={0.08} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 4" />
          <XAxis
            dataKey="started_at"
            tickFormatter={(value: string) => date.format(Date.parse(value))}
            tick={TICKS}
            tickLine={false}
            axisLine={false}
            minTickGap={24}
          />
          <YAxis
            width={56}
            tick={TICKS}
            tickLine={false}
            axisLine={false}
            tickFormatter={formatWholeUsd}
          />
          <Tooltip
            filterNull={false}
            cursor={{ fill: "rgba(192, 132, 252, 0.08)" }}
            content={({ active, payload }) => {
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Recharts passes through the chart's original interval.
              const interval = payload[0]?.payload as WeeklyQuotaInterval | undefined;
              if (!active || !interval) {
                return null;
              }
              return (
                <div className={TOOLTIP}>
                  <p className="font-medium text-starlight-parchment">
                    {dateTime.formatRange(
                      Date.parse(interval.started_at),
                      Date.parse(interval.ended_at),
                    )}
                  </p>
                  <p className="mt-1 font-mono text-sm font-semibold text-starlight-gold">
                    {impliedValue(interval)}
                    {interval.in_progress ? (
                      <span className="ml-1.5 font-sans text-[11px] font-normal text-starlight-lilac">
                        · In progress
                      </span>
                    ) : null}
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                    <span>API {formatWholeUsd(interval.observed_usd)}</span>
                    <span>Δ {formatPercent(interval.used_percent)}</span>
                    <span>{INTERVAL_STATUS_LABEL[interval.status]}</span>
                  </div>
                </div>
              );
            }}
          />
          <Bar
            dataKey="implied_weekly_usd"
            maxBarSize={36}
            radius={[6, 6, 0, 0]}
            isAnimationActive={false}
          >
            {intervals.map((interval) => (
              <Cell
                key={interval.started_at}
                fill={
                  interval.in_progress
                    ? `url(#weekly-bar-live-${gradientId})`
                    : `url(#weekly-bar-${gradientId})`
                }
                stroke={
                  interval.in_progress ? "var(--starlight-lilac)" : "rgba(192, 132, 252, 0.35)"
                }
                strokeWidth={1}
                strokeDasharray={interval.in_progress ? "3 3" : "none"}
              />
            ))}
          </Bar>
          <Line
            dataKey="implied_weekly_usd"
            stroke="var(--starlight-gold)"
            dot={{ r: 2.5, fill: "var(--starlight-gold)", strokeWidth: 0 }}
            activeDot={{
              r: 4.5,
              fill: "var(--starlight-gold)",
              stroke: "var(--starlight-night)",
              strokeWidth: 2,
            }}
            strokeWidth={1.75}
            connectNulls={false}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

interface RemainingPoint {
  time: number;
  remaining: number | null;
  resetsAt?: string | null;
  event?: QuotaReset | undefined;
}

export function RemainingChart({
  series,
  resets,
  timezone,
  label,
}: {
  series: QuotaHistorySeries;
  resets: Array<QuotaReset>;
  timezone: string;
  label: string;
}) {
  const weekly = isWeeklyWindow(series);
  const resetMarkers = weekly ? resets : [];
  const points: Array<RemainingPoint> = [];
  // History resets arrive newest first; attach them while walking samples oldest first.
  let nextReset = resetMarkers.length - 1;
  for (const sample of series.points) {
    const time = Date.parse(sample.sampled_at);
    const previous = points.at(-1);
    if (sample.reset_before && previous) {
      points.push({ time: (previous.time + time) / 2, remaining: null });
    }
    let event: QuotaReset | undefined;
    for (let reset = resetMarkers[nextReset]; reset; reset = resetMarkers[nextReset]) {
      const detected = Date.parse(reset.detected_at);
      if (detected > time) {
        break;
      }
      if (!event && detected === time) {
        event = reset;
      }
      nextReset -= 1;
    }
    points.push({
      time,
      remaining: effectiveRemaining(sample),
      resetsAt: sample.resets_at,
      event,
    });
  }
  const date = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: timezone,
  });
  const tickDate = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: timezone,
  });
  const gradientId = useId().replaceAll(":", "");
  const first = points[0]?.time;
  const last = points.at(-1)?.time;
  const ticks =
    first !== undefined && last !== undefined && last - first < 86_400_000 ? date : tickDate;
  return (
    <div role="group" aria-label={`${label} remaining quota chart`} className="h-48 min-w-0">
      <ResponsiveContainer initialDimension={{ width: 300, height: 192 }}>
        <AreaChart data={points} margin={{ right: 12, top: 10, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={`remaining-area-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--starlight-periwinkle)" stopOpacity={0.34} />
              <stop offset="85%" stopColor="var(--starlight-violet)" stopOpacity={0.05} />
              <stop offset="100%" stopColor="var(--starlight-violet)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 4" />
          <XAxis
            dataKey="time"
            type="number"
            scale="time"
            domain={["dataMin", "dataMax"]}
            tickFormatter={(value: number) => ticks.format(value)}
            tick={TICKS}
            tickLine={false}
            axisLine={false}
            minTickGap={24}
          />
          <YAxis
            width={48}
            domain={[0, 100]}
            ticks={[0, 25, 50, 75, 100]}
            tickFormatter={formatPercent}
            tick={TICKS}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            filterNull={false}
            content={({ active, payload }) => {
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Recharts passes through the chart's original point.
              const point = payload[0]?.payload as RemainingPoint | undefined;
              if (!active || !point || point.remaining === null) {
                return null;
              }
              return (
                <div className={TOOLTIP}>
                  <p className="font-medium text-starlight-parchment">{date.format(point.time)}</p>
                  <p className="mt-1 font-mono text-sm font-semibold text-starlight-blush">
                    {formatPercent(point.remaining)}{" "}
                    <span className="font-sans text-[11px] font-normal text-muted-foreground">
                      remaining
                    </span>
                  </p>
                  {weekly && point.resetsAt && (
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      Next reset {date.format(Date.parse(point.resetsAt))}
                    </p>
                  )}
                  {weekly && point.event && (
                    <p className="mt-1 text-[11px] font-medium text-starlight-gold">
                      ✦ {resetLabel(point.event)}
                    </p>
                  )}
                </div>
              );
            }}
          />
          {resetMarkers.map((reset) => (
            <ReferenceLine
              key={`${reset.detected_at}:${reset.kind}`}
              x={Date.parse(reset.detected_at)}
              stroke={
                reset.kind === "scheduled_reset" ? "var(--starlight-gold)" : "var(--starlight-rose)"
              }
              strokeOpacity={0.75}
              strokeDasharray={reset.kind === "scheduled_reset" ? "5 4" : "2 3"}
            />
          ))}
          <Area
            type="monotone"
            dataKey="remaining"
            stroke="var(--starlight-periwinkle)"
            strokeWidth={2}
            fill={`url(#remaining-area-${gradientId})`}
            dot={
              points.length < 30
                ? { r: 2.25, fill: "var(--starlight-periwinkle)", strokeWidth: 0 }
                : false
            }
            activeDot={{
              r: 4.5,
              fill: "var(--starlight-blush)",
              stroke: "var(--starlight-night)",
              strokeWidth: 2,
            }}
            connectNulls={false}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
