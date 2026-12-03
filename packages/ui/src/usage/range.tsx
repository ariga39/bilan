import { inputIncludingCache } from "@bilan/shared";
import type { ColumnDef } from "@tanstack/react-table";
import type { UsageRangePoint, UsageRangeResponse, UsageRangeSeries } from "@bilan/shared";
import { Activity, ChevronDown } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { formatCompactNumber, formatNumber } from "../lib/format";
import { cn } from "../lib/utils";
import type { UsagePresentationResolver } from "../plugin-types";
import { Card, CardContent, CardHeader, CardTitle } from "../primitives/card";
import {
  TOKEN_COLUMNS,
  buildRangeTrendPoints,
  estimateLabel,
  estimateValue,
  formatCacheHitRate,
  formatMetric,
  meteredCaption,
  overallCoverageBasis,
  rangeWindowLabel,
  sourceAccent,
  sourceLabel,
  unitLabel,
} from "./helpers";
import type { NumberMode, RangeTrendPoint } from "./helpers";
import { SortableUsageTable, TokenCell, metricColumns } from "./tables";

function seriesHasTokenMetrics(series: UsageRangeSeries): boolean {
  return (
    series.totals.input_tokens !== null ||
    series.totals.output_tokens !== null ||
    series.totals.cache_hit_rate !== null ||
    series.points.some(
      (point) =>
        point.input_tokens !== null ||
        point.output_tokens !== null ||
        point.cache_hit_rate !== null,
    )
  );
}

function CacheRate({
  series,
  presentations,
}: {
  series: UsageRangeSeries;
  presentations?: UsagePresentationResolver | undefined;
}) {
  const { totals } = series;
  if (totals.cache_hit_rate === null) {
    return (
      <span
        aria-label="Cache hit rate unavailable"
        title="Unavailable because the cached-input and input counters are missing, cover different units, or the input denominator is zero."
        className="text-muted-foreground/70"
      >
        —
      </span>
    );
  }
  const partial =
    totals.cached_counted < totals.unit_count || totals.input_counted < totals.unit_count;
  return (
    <span
      aria-label={`Cache hit rate ${formatCacheHitRate(totals.cache_hit_rate)}`}
      title={`${formatNumber(totals.cached_tokens ?? 0)} cached input tokens / ${formatNumber(
        inputIncludingCache(
          totals.input_tokens,
          totals.cached_tokens,
          presentations?.(series.source)?.tokenAccounting,
        ) ?? 0,
      )} input tokens · ${formatNumber(totals.cached_counted)}/${formatNumber(
        totals.unit_count,
      )} ${unitLabel(series.unit_kind).toLowerCase()} measured`}
      className="inline-flex max-w-full flex-wrap items-baseline gap-x-1 tabular-nums"
    >
      <span>{formatCacheHitRate(totals.cache_hit_rate)}</span>
      {partial ? (
        <span className="text-[10px] font-normal text-starlight-gold/80">
          {formatNumber(totals.cached_counted)}/{formatNumber(totals.unit_count)}{" "}
          {series.unit_kind === "step" ? "steps" : "req"}
        </span>
      ) : null}
    </span>
  );
}

function seriesHasValueTrend(series: UsageRangeSeries): boolean {
  return series.points.some(
    (point) =>
      point.valuation !== undefined && point.valuation !== null && point.valuation.usd !== null,
  );
}

function formatUsdAxis(value: number): string {
  if (!Number.isFinite(value)) {
    return "";
  }
  if (value === 0) {
    return "$0";
  }
  if (value > 0 && value < 1) {
    return "<$1";
  }
  return `$${formatCompactNumber(Math.round(value))}`;
}

/**
 * Volume metrics (requests, input, output, est. API value) render as discrete
 * bars; cache hit rate is a continuous 0–100% ratio so it renders as a smooth
 * area line.
 */
function TrendChart({
  series,
  range,
  metric,
  title,
  color,
  percent = false,
  currency = false,
  mode,
  presentations,
}: {
  series: UsageRangeSeries;
  range: UsageRangeResponse;
  metric: "requests" | "input" | "output" | "cacheHitRate" | "value";
  title: string;
  color: string;
  percent?: boolean;
  currency?: boolean;
  mode: NumberMode;
  presentations?: UsagePresentationResolver | undefined;
}) {
  const points = buildRangeTrendPoints(series, range);
  const gradientId =
    `range-${series.source}-${series.account ?? ""}-${series.accounting_basis}-${metric}`.replaceAll(
      /[^a-zA-Z0-9-]/gu,
      "-",
    );
  const tooltipStyle = {
    backgroundColor: "var(--starlight-tooltip)",
    borderRadius: "var(--radius-md)",
    borderColor: "rgba(245, 208, 138, 0.35)",
    color: "var(--starlight-mist)",
    fontSize: "11px",
    boxShadow: "0 10px 28px -8px rgba(15, 11, 34, 0.85)",
  };

  return (
    <div className="min-w-0 rounded-xl border border-starlight-gold/12 bg-starlight-abyss/70 p-2.5">
      <p className="text-[10px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
        {title}
      </p>
      <div
        className="mt-1.5 h-24 w-full"
        role="img"
        aria-label={`${title} trend for ${sourceLabel(series.source, series.account, presentations?.(series.source))} · ${series.accounting_basis} · ${series.unit_kind}`}
      >
        <ResponsiveContainer width="100%" height="100%">
          {percent ? (
            <AreaChart data={points} margin={{ top: 6, right: 4, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color} stopOpacity={0.48} />
                  <stop offset="100%" stopColor={color} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid
                vertical={false}
                stroke="rgba(245, 208, 138, 0.1)"
                strokeDasharray="3 3"
              />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={false}
                minTickGap={22}
                tick={{ fontSize: 9, fill: "var(--muted-foreground)" }}
              />
              <YAxis
                width={34}
                allowDecimals
                domain={[0, 1]}
                tickFormatter={(value) => formatCacheHitRate(Number(value))}
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 9, fill: "var(--muted-foreground)" }}
              />
              <Tooltip
                cursor={{ stroke: "rgba(94, 234, 212, 0.4)" }}
                formatter={(value) => {
                  const numeric = Number(value);
                  if (!Number.isFinite(numeric)) {
                    return ["NA", title];
                  }
                  return [formatCacheHitRate(numeric), title];
                }}
                contentStyle={tooltipStyle}
              />
              <Area
                type="monotone"
                dataKey={metric}
                name={title}
                stroke={color}
                strokeWidth={1.8}
                fill={`url(#${gradientId})`}
                connectNulls={false}
                dot={{ r: 1.8, fill: color, strokeWidth: 0 }}
                isAnimationActive={false}
              />
            </AreaChart>
          ) : (
            <BarChart data={points} margin={{ top: 6, right: 4, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color} stopOpacity={0.95} />
                  <stop offset="100%" stopColor={color} stopOpacity={0.42} />
                </linearGradient>
              </defs>
              <CartesianGrid
                vertical={false}
                stroke="rgba(245, 208, 138, 0.1)"
                strokeDasharray="3 3"
              />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={false}
                minTickGap={22}
                tick={{ fontSize: 9, fill: "var(--muted-foreground)" }}
              />
              <YAxis
                width={36}
                allowDecimals={currency}
                domain={[0, "auto"]}
                tickFormatter={(value) =>
                  currency ? formatUsdAxis(Number(value)) : formatCompactNumber(Number(value))
                }
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 9, fill: "var(--muted-foreground)" }}
              />
              <Tooltip
                cursor={{ fill: "rgba(244, 114, 182, 0.1)" }}
                formatter={(value, _name, entry: { payload?: RangeTrendPoint }) => {
                  const point = entry.payload;
                  const numeric = Number(value);
                  if (!Number.isFinite(numeric)) {
                    return ["NA", title];
                  }
                  return [
                    currency
                      ? estimateLabel({
                          usd: numeric,
                          priced: point?.priced ?? 0,
                          excluded: point?.excluded,
                          requests: point?.requests ?? 0,
                        })
                      : formatMetric(numeric, mode),
                    title,
                  ];
                }}
                contentStyle={tooltipStyle}
              />
              <Bar
                dataKey={metric}
                name={title}
                fill={`url(#${gradientId})`}
                radius={[4, 4, 1, 1]}
                maxBarSize={14}
                isAnimationActive={false}
              />
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function RangeDetailTable({
  series,
  mode,
  range,
  hasTokens,
  presentations,
}: {
  series: UsageRangeSeries;
  mode: NumberMode;
  range: UsageRangeResponse;
  hasTokens: boolean;
  presentations?: UsagePresentationResolver | undefined;
}) {
  const hour = new Intl.DateTimeFormat("en-GB", {
    timeZone: range.timezone,
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "shortOffset",
  });
  const tableTitle = range.granularity === "hour" ? "Hourly data" : "Daily data";
  const hasValuation = series.points.some(
    (point) => point.valuation !== undefined && point.valuation !== null,
  );
  const tokenCols = hasTokens
    ? TOKEN_COLUMNS.filter((column) =>
        ["input_tokens", "cached_tokens", "output_tokens"].includes(column.value),
      )
    : [];
  const columns: Array<ColumnDef<UsageRangePoint>> = [
    {
      accessorKey: "start",
      header: "Start",
      cell: ({ row: { original: point } }) => (
        <span>
          {point.date}
          {range.granularity === "hour" ? " " + hour.format(new Date(point.start)) : ""}
          {point.includes_current_hour ? (
            <span className="ml-1 text-[10px] text-muted-foreground">(partial)</span>
          ) : null}
        </span>
      ),
    },
    ...metricColumns<UsageRangePoint>(mode, tokenCols, series.unit_kind),
    ...(hasTokens
      ? [
          {
            id: "cache_hit_rate",
            header: "Cache hit",
            accessorFn: (point: UsageRangePoint) => point.cache_hit_rate ?? undefined,
            sortingFn: "basic" as const,
            sortUndefined: "last" as const,
            sortDescFirst: true,
            cell: ({ row: { original: point } }: { row: { original: UsageRangePoint } }) =>
              point.cache_hit_rate === null ? (
                <span aria-label="Cache hit rate unavailable" className="text-muted-foreground/70">
                  —
                </span>
              ) : (
                formatCacheHitRate(point.cache_hit_rate)
              ),
          },
        ]
      : []),
    ...(hasValuation
      ? [
          {
            id: "value",
            header: "Est. API value",
            accessorFn: (point: UsageRangePoint) => point.valuation?.usd ?? undefined,
            sortingFn: "basic" as const,
            sortUndefined: "last" as const,
            sortDescFirst: true,
            cell: ({ row: { original: point } }: { row: { original: UsageRangePoint } }) => {
              if (!point.valuation || point.valuation.usd === null) {
                return <span className="text-muted-foreground/60">NA</span>;
              }
              return (
                <span className="font-medium text-starlight-star">
                  {estimateLabel({ ...point.valuation, requests: point.unit_count })}
                </span>
              );
            },
          },
        ]
      : []),
  ];
  return (
    <details className="group rounded-xl border border-starlight-gold/15 bg-starlight-abyss/65 text-xs">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 font-medium text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
        <span>
          {tableTitle} ({series.points.length})
        </span>
        <ChevronDown
          aria-hidden="true"
          className="size-3.5 text-starlight-gold/70 transition-transform duration-200 group-open:rotate-180"
        />
      </summary>
      <div className="border-t border-starlight-gold/12 p-2.5">
        <SortableUsageTable
          data={series.points}
          columns={columns}
          initialSort={{ id: "start", desc: false }}
          label={`Rolling detail for ${sourceLabel(series.source, series.account, presentations?.(series.source))} · ${series.accounting_basis} · ${series.unit_kind}`}
        />
      </div>
    </details>
  );
}

function RangeSeriesPanel({
  series,
  range,
  mode,
  presentations,
}: {
  series: UsageRangeSeries;
  range: UsageRangeResponse;
  mode: NumberMode;
  presentations?: UsagePresentationResolver | undefined;
}) {
  const metered = meteredCaption(
    series.totals.unit_count,
    series.totals.coverage_gaps,
    [
      {
        value: series.totals.input_tokens,
        counted: series.totals.input_counted,
        units: series.totals.unit_count,
      },
      {
        value: series.totals.output_tokens,
        counted: series.totals.output_counted,
        units: series.totals.unit_count,
      },
    ],
    {
      unit: unitLabel(series.unit_kind).toLowerCase(),
      basis: overallCoverageBasis(presentations?.(series.source)),
    },
  );
  const accent = sourceAccent(series.source, presentations);
  const hasTokens = seriesHasTokenMetrics(series);
  const hasValueTrend = seriesHasValueTrend(series);
  const estimate = estimateValue(
    range.rows.filter(
      (row) =>
        row.source === series.source &&
        (row.account ?? null) === (series.account ?? null) &&
        row.accounting_basis === series.accounting_basis &&
        row.unit_kind === series.unit_kind,
    ),
  );

  return (
    <div
      role="group"
      aria-label={`Rolling usage for ${sourceLabel(series.source, series.account, presentations?.(series.source))} · ${series.accounting_basis} · ${series.unit_kind}`}
      className="relative min-w-0 space-y-3 overflow-hidden rounded-xl border border-starlight-gold/18 bg-starlight-void/80 p-3.5"
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-4 top-0 h-[2px] bg-gradient-to-r",
          accent.accentLine,
        )}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex items-center gap-2"
          title={`${series.accounting_basis} · ${series.unit_kind}`}
        >
          <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", accent.dot)} />
          <h3
            style={{ fontFamily: "var(--font-display)" }}
            className={cn("text-sm font-semibold tracking-wide", accent.title)}
          >
            {sourceLabel(series.source, series.account, presentations?.(series.source))}
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {estimate.usd !== null && !hasValueTrend ? (
            <span className="rounded-full border border-starlight-gold/30 bg-starlight-gold/10 px-2.5 py-0.5 text-[11px] font-medium text-starlight-star tabular-nums">
              Est. API value {estimateLabel(estimate)}
            </span>
          ) : null}
          {metered ? (
            <span
              className="rounded-full border border-starlight-gold/18 bg-starlight-abyss/80 px-2 py-0.5 text-[10px] text-starlight-violet-muted"
              title={metered.title}
            >
              {metered.text}
            </span>
          ) : null}
        </div>
      </div>

      {hasTokens ? (
        <>
          <dl
            className={cn(
              "grid grid-cols-2 gap-2.5",
              hasValueTrend ? "sm:grid-cols-3 lg:grid-cols-5" : "sm:grid-cols-4",
            )}
          >
            {hasValueTrend ? (
              <div className="min-w-0 rounded-xl border border-starlight-gold/25 bg-starlight-gold/[0.06] px-3 py-2">
                <dt className="text-[10px] font-medium uppercase tracking-[0.12em] text-starlight-gold/85">
                  Est. API value
                </dt>
                <dd className="mt-0.5 wrap-anywhere text-lg font-bold tracking-tight text-starlight-star tabular-nums sm:text-xl">
                  {estimateLabel(estimate)}
                </dd>
              </div>
            ) : null}
            <div className="min-w-0 rounded-xl border border-starlight-gold/12 bg-starlight-abyss/70 px-3 py-2">
              <dt className="text-[10px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
                {unitLabel(series.unit_kind)}
              </dt>
              <dd
                className="mt-0.5 wrap-anywhere text-lg font-bold tracking-tight text-starlight-mist tabular-nums sm:text-xl"
                title={formatNumber(series.totals.unit_count)}
              >
                {formatMetric(series.totals.unit_count, mode)}
              </dd>
            </div>
            <div className="min-w-0 rounded-xl border border-starlight-gold/12 bg-starlight-abyss/70 px-3 py-2">
              <dt className="text-[10px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
                Input
              </dt>
              <dd className="mt-0.5 wrap-anywhere text-lg font-semibold text-starlight-parchment sm:text-xl">
                <TokenCell
                  unitKind={series.unit_kind}
                  aggregate={{
                    value: series.totals.input_tokens,
                    counted: series.totals.input_counted,
                    units: series.totals.unit_count,
                  }}
                  mode={mode}
                />
              </dd>
            </div>
            <div className="min-w-0 rounded-xl border border-starlight-gold/12 bg-starlight-abyss/70 px-3 py-2">
              <dt className="text-[10px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
                Output
              </dt>
              <dd className="mt-0.5 wrap-anywhere text-lg font-semibold text-starlight-blush sm:text-xl">
                <TokenCell
                  unitKind={series.unit_kind}
                  aggregate={{
                    value: series.totals.output_tokens,
                    counted: series.totals.output_counted,
                    units: series.totals.unit_count,
                  }}
                  mode={mode}
                />
              </dd>
            </div>
            <div className="min-w-0 rounded-xl border border-starlight-gold/12 bg-starlight-abyss/70 px-3 py-2">
              <dt className="text-[10px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
                Cache hit rate
              </dt>
              <dd className="mt-0.5 wrap-anywhere text-lg font-semibold text-starlight-teal-soft sm:text-xl">
                <CacheRate series={series} presentations={presentations} />
              </dd>
            </div>
          </dl>

          <div
            className={cn(
              "grid gap-2.5 sm:grid-cols-2",
              hasValueTrend ? "lg:grid-cols-5" : "lg:grid-cols-4",
            )}
          >
            {hasValueTrend ? (
              <TrendChart
                series={series}
                presentations={presentations}
                range={range}
                metric="value"
                title="Est. API value"
                color="var(--starlight-gold)"
                currency
                mode={mode}
              />
            ) : null}
            <TrendChart
              series={series}
              presentations={presentations}
              range={range}
              metric="requests"
              title={unitLabel(series.unit_kind)}
              color="var(--starlight-star)"
              mode={mode}
            />
            <TrendChart
              series={series}
              presentations={presentations}
              range={range}
              metric="input"
              title="Input tokens"
              color="var(--starlight-blush)"
              mode={mode}
            />
            <TrendChart
              series={series}
              presentations={presentations}
              range={range}
              metric="output"
              title="Output tokens"
              color="var(--starlight-periwinkle)"
              mode={mode}
            />
            <TrendChart
              series={series}
              presentations={presentations}
              range={range}
              metric="cacheHitRate"
              title="Cache hit rate"
              color="var(--starlight-teal)"
              percent
              mode={mode}
            />
          </div>
        </>
      ) : (
        <div className="grid gap-2.5 sm:grid-cols-[160px_1fr]">
          <dl className="flex flex-col justify-center rounded-xl border border-starlight-gold/12 bg-starlight-abyss/70 px-3.5 py-2.5">
            <dt className="text-[10px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
              {unitLabel(series.unit_kind)}
            </dt>
            <dd
              className="mt-0.5 wrap-anywhere text-2xl font-bold tracking-tight text-starlight-mist tabular-nums"
              title={formatNumber(series.totals.unit_count)}
            >
              {formatMetric(series.totals.unit_count, mode)}
            </dd>
          </dl>
          <TrendChart
            series={series}
            presentations={presentations}
            range={range}
            metric="requests"
            title={unitLabel(series.unit_kind)}
            color="var(--starlight-arcane)"
            mode={mode}
          />
        </div>
      )}

      <RangeDetailTable
        series={series}
        mode={mode}
        range={range}
        hasTokens={hasTokens}
        presentations={presentations}
      />
    </div>
  );
}

export function RollingUsageSection({
  range,
  mode,
  loading = false,
  updating = false,
  error = null,
  presentations,
}: {
  range: UsageRangeResponse | null;
  mode: NumberMode;
  loading?: boolean;
  updating?: boolean;
  error?: string | null;
  presentations?: UsagePresentationResolver | undefined;
}) {
  return (
    <Card
      className={cn("min-w-0 gap-3 py-4 transition-opacity duration-150", updating && "opacity-65")}
    >
      <CardHeader className="px-4 pb-0">
        <CardTitle
          style={{ fontFamily: "var(--font-display)" }}
          className="flex items-center gap-2 text-sm tracking-[0.1em] text-starlight-parchment sm:text-base"
        >
          <span className="flex size-6 items-center justify-center rounded-full border border-teal-300/40 bg-teal-400/15 text-teal-200">
            <Activity className="size-3.5" aria-hidden="true" />
          </span>
          Rolling usage
        </CardTitle>
      </CardHeader>

      <CardContent className="space-y-3 px-4">
        {range === null ? (
          <p className="rounded-xl border border-dashed border-starlight-gold/20 bg-starlight-abyss/60 px-4 py-6 text-sm text-muted-foreground">
            {loading ? "Loading rolling usage…" : (error ?? "Rolling usage is unavailable.")}
          </p>
        ) : range.series.length === 0 ? (
          <p className="rounded-xl border border-dashed border-starlight-gold/20 bg-starlight-abyss/60 px-4 py-6 text-sm text-muted-foreground">
            No usage in this rolling {rangeWindowLabel(range.window).toLowerCase()} range.
          </p>
        ) : (
          range.series.map((series) => (
            <RangeSeriesPanel
              key={`${series.source}\u0000${series.account ?? ""}\u0000${series.accounting_basis}\u0000${series.unit_kind}`}
              series={series}
              range={range}
              mode={mode}
              presentations={presentations}
            />
          ))
        )}
      </CardContent>
    </Card>
  );
}
