import { effectiveRemaining } from "@bilan/shared";
import type { QuotaHistorySeries, QuotaReset, WeeklyQuotaCycle } from "@bilan/shared";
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

const TICKS = { fontSize: 11, fill: "var(--muted-foreground)" };
const TOOLTIP = "rounded-lg border bg-popover p-2.5 text-xs text-popover-foreground shadow-lg";
const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const preciseDollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const percent = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

export const formatPercent = (value: number | null) =>
  value === null ? "—" : `${percent.format(value)}%`;
export const observedValue = (value: number | null) =>
  value === null ? "—" : preciseDollars.format(value);

export function impliedValue(cycle: WeeklyQuotaCycle): string {
  if (cycle.implied_weekly_usd === null) {
    return "NA";
  }
  if (cycle.status === "partial") {
    return `≥${dollars.format(Math.floor(cycle.implied_weekly_usd))} (partial)`;
  }
  return dollars.format(cycle.implied_weekly_usd);
}

export function resetLabel(reset: QuotaReset): string {
  if (reset.kind === "scheduled_reset") {
    return "Scheduled";
  }
  return reset.reset_scope === "full" ? "Mid-cycle reset" : "Mid-cycle refill";
}

export function WeeklyValueChart({
  cycles,
  timezone,
  label,
}: {
  cycles: Array<WeeklyQuotaCycle>;
  timezone: string;
  label: string;
}) {
  const date = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: timezone,
  });
  return (
    <div role="group" aria-label={`${label} weekly value chart`} className="h-44 min-w-0">
      <ResponsiveContainer initialDimension={{ width: 300, height: 176 }}>
        <ComposedChart data={cycles} margin={{ right: 8, top: 8 }}>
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
            tickFormatter={(value: number) => dollars.format(value)}
          />
          <Tooltip
            content={({ active, label: start }) => {
              const cycle = cycles.find((item) => item.started_at === start);
              if (!active || !cycle) {
                return null;
              }
              return (
                <div className={TOOLTIP}>
                  <p>
                    {date.formatRange(Date.parse(cycle.started_at), Date.parse(cycle.ended_at))}
                  </p>
                  <p className="text-starlight-gold">
                    {impliedValue(cycle)}
                    {cycle.in_progress ? " · In progress" : ""}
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
            {cycles.map((cycle) => (
              <Cell
                key={cycle.started_at}
                fill="var(--starlight-violet)"
                fillOpacity={cycle.in_progress ? 0.22 : 0.56}
                stroke={cycle.in_progress ? "var(--starlight-lilac)" : "none"}
                strokeDasharray={cycle.in_progress ? "3 3" : "none"}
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
  const points: Array<{ time: number; remaining: number | null; resetsAt: string | null }> = [];
  for (const sample of series.points) {
    const time = Date.parse(sample.sampled_at);
    const previous = points.at(-1);
    if (sample.reset_before && previous) {
      points.push({ time: (previous.time + time) / 2, remaining: null, resetsAt: null });
    }
    points.push({ time, remaining: effectiveRemaining(sample), resetsAt: sample.resets_at });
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
  const resetsAtTime = new Map(resets.map((reset) => [Date.parse(reset.detected_at), reset]));
  const samplesAtTime = new Map(points.map((point) => [point.time, point]));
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
            content={({ active, label: value }) => {
              if (!active || typeof value !== "number") {
                return null;
              }
              const point = samplesAtTime.get(value);
              const event = resetsAtTime.get(value);
              if (!point || point.remaining === null) {
                return null;
              }
              return (
                <div className={TOOLTIP}>
                  <p>{date.format(value)}</p>
                  <p className="text-starlight-blush">{formatPercent(point.remaining)} remaining</p>
                  {point.resetsAt && <p>Next reset {date.format(Date.parse(point.resetsAt))}</p>}
                  {event && <p>{resetLabel(event)}</p>}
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
