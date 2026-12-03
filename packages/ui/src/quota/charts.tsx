import { effectiveRemaining } from "@bilan/shared";
import type { QuotaHistorySeries, QuotaReset, WeeklyQuotaInterval } from "@bilan/shared";
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { formatWholeUsd } from "../lib/format";

const TICKS = { fontSize: 11, fill: "var(--muted-foreground)" };
const TOOLTIP =
  "rounded-xl border border-starlight-gold/25 bg-starlight-night p-2.5 text-xs text-starlight-parchment shadow-lg";
const percent = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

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
    <div role="group" aria-label={`${label} weekly value chart`} className="h-44 min-w-0">
      <ResponsiveContainer initialDimension={{ width: 300, height: 176 }}>
        <ComposedChart data={intervals} margin={{ right: 8, top: 8 }}>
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
            content={({ active, payload }) => {
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Recharts passes through the chart's original interval.
              const interval = payload[0]?.payload as WeeklyQuotaInterval | undefined;
              if (!active || !interval) {
                return null;
              }
              return (
                <div className={TOOLTIP}>
                  <p>
                    {dateTime.formatRange(
                      Date.parse(interval.started_at),
                      Date.parse(interval.ended_at),
                    )}
                  </p>
                  <p className="text-starlight-gold">
                    {impliedValue(interval)}
                    {interval.in_progress ? " · In progress" : ""}
                  </p>
                </div>
              );
            }}
          />
          <Bar
            dataKey="implied_weekly_usd"
            maxBarSize={34}
            radius={[4, 4, 0, 0]}
            isAnimationActive={false}
          >
            {intervals.map((interval) => (
              <Cell
                key={interval.started_at}
                fill="var(--starlight-violet)"
                fillOpacity={interval.in_progress ? 0.22 : 0.56}
                stroke={interval.in_progress ? "var(--starlight-lilac)" : "none"}
                strokeDasharray={interval.in_progress ? "3 3" : "none"}
              />
            ))}
          </Bar>
          <Line
            dataKey="implied_weekly_usd"
            stroke="var(--starlight-gold)"
            dot={{ r: 2 }}
            strokeWidth={1.5}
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
  const points: Array<RemainingPoint> = [];
  // History resets arrive newest first; attach them while walking samples oldest first.
  let nextReset = resets.length - 1;
  for (const sample of series.points) {
    const time = Date.parse(sample.sampled_at);
    const previous = points.at(-1);
    if (sample.reset_before && previous) {
      points.push({ time: (previous.time + time) / 2, remaining: null });
    }
    let event: QuotaReset | undefined;
    for (let reset = resets[nextReset]; reset; reset = resets[nextReset]) {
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
  const first = points[0]?.time;
  const last = points.at(-1)?.time;
  const ticks =
    first !== undefined && last !== undefined && last - first < 86_400_000 ? date : tickDate;
  return (
    <div role="group" aria-label={`${label} remaining quota chart`} className="h-44 min-w-0">
      <ResponsiveContainer initialDimension={{ width: 300, height: 176 }}>
        <LineChart data={points} margin={{ right: 12, top: 8 }}>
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
                  <p>{date.format(point.time)}</p>
                  <p className="text-starlight-blush">{formatPercent(point.remaining)} remaining</p>
                  {point.resetsAt && <p>Next reset {date.format(Date.parse(point.resetsAt))}</p>}
                  {point.event && <p>{resetLabel(point.event)}</p>}
                </div>
              );
            }}
          />
          {resets.map((reset) => (
            <ReferenceLine
              key={`${reset.detected_at}:${reset.kind}`}
              x={Date.parse(reset.detected_at)}
              stroke={
                reset.kind === "scheduled_reset" ? "var(--starlight-gold)" : "var(--starlight-rose)"
              }
              strokeDasharray={reset.kind === "scheduled_reset" ? "5 4" : "2 3"}
            />
          ))}
          <Line
            dataKey="remaining"
            stroke="var(--starlight-periwinkle)"
            strokeWidth={2}
            dot={points.length < 30 ? { r: 2 } : false}
            connectNulls={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
