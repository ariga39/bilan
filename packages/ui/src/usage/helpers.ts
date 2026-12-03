import {
  HOUR_MS,
  currentMonthInTimeZone,
  localDateInTimeZone,
  monthRangeUtc,
  usageRangeHours,
  utcSecondIso,
} from "@bilan/shared";
import type {
  UsageBreakdownRow,
  UsageCounters,
  UsageRangePoint,
  UsageRangeResponse,
  UsageRangeSeries,
  UsageRangeWindow,
  UsageTokenColumn,
} from "@bilan/shared";

import { formatCompactNumber, formatNumber, formatWholeUsd } from "../lib/format";
import type {
  CoverageBasis,
  SubscriptionUsageAccent,
  UsagePresentationResolver,
  UsageSourcePresentation,
} from "../plugin-types";

export function monthLabel(month: string): string {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year ?? 1970, (monthNumber ?? 1) - 1, 1)));
}

export function monthRangeLabel(month: string, timezone: string): string {
  const range = monthRangeUtc(month, timezone);
  const start = new Date(range.start);
  const end = new Date(new Date(range.end).getTime() - 1);
  const format = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: timezone,
  });
  return `${format.format(start)} – ${format.format(end)}`;
}

export function usagePeriod(month: string, timezone: string, generatedAt: string) {
  const now = new Date(generatedAt);
  return {
    currentMonth: currentMonthInTimeZone(now, timezone),
    today: localDateInTimeZone(generatedAt, timezone),
    isCurrentMonth: month === currentMonthInTimeZone(now, timezone),
  };
}

export function unitLabel(kind: string) {
  return kind === "step" ? "Steps" : "Requests";
}

export function sourceLabel(
  source: string,
  account?: string | null,
  presentation?: UsageSourcePresentation | null,
): string {
  if (!presentation) {
    return source;
  }
  return account && presentation.hasPerAccountUsage
    ? `${presentation.label} · ${account}`
    : presentation.label;
}

export const FALLBACK_USAGE_ACCENT: SubscriptionUsageAccent = {
  dot: "bg-starlight-arcane shadow-[0_0_8px_rgba(192,132,252,0.75)]",
  title: "text-starlight-lilac",
  accentLine: "from-starlight-arcane/60 via-starlight-violet/40 to-transparent",
};

export function sourceAccent(
  source: string,
  resolve?: UsagePresentationResolver,
): SubscriptionUsageAccent {
  return resolve?.(source)?.accent ?? FALLBACK_USAGE_ACCENT;
}

export const RANGE_WINDOW_OPTIONS: ReadonlyArray<{
  value: UsageRangeWindow;
  label: string;
  shortLabel: string;
}> = [
  { value: "24h", label: "Last 24 hours", shortLabel: "24h" },
  { value: "7d", label: "Last 7 days", shortLabel: "7d" },
  { value: "30d", label: "Last 30 days", shortLabel: "30d" },
];

export function rangeWindowLabel(window: UsageRangeWindow): string {
  return RANGE_WINDOW_OPTIONS.find((option) => option.value === window)?.label ?? window;
}

export function rangeBoundaryLabel(
  range: Pick<UsageRangeResponse, "range_start" | "range_end" | "timezone">,
): string {
  const format = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: range.timezone,
  });
  const start = new Date(range.range_start);
  const end = new Date(Date.parse(range.range_end) - 1);
  return `${format.format(start)} – ${format.format(end)}`;
}

function hourLabel(timestamp: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: timezone,
  }).format(new Date(timestamp));
}

function dayLabel(date: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00Z`));
}

export interface RangeTrendPoint {
  key: string;
  label: string;
  requests: number | null;
  input: number | null;
  output: number | null;
  cacheHitRate: number | null;
  value: number | null;
  priced?: number;
  excluded?: number;
}

function trendPoint(point: UsageRangePoint): Omit<RangeTrendPoint, "label"> {
  return {
    key: point.start,
    requests: point.unit_count,
    input: point.input_tokens,
    output: point.output_tokens,
    cacheHitRate: point.cache_hit_rate,
    value: point.valuation?.usd ?? null,
    priced: point.valuation?.priced ?? 0,
    excluded: point.valuation?.excluded ?? 0,
  };
}

/**
 * Expands observed points across the bounded range so missing hours/days stay
 * null gaps instead of being silently connected or filled with zero.
 */
export function buildRangeTrendPoints(
  series: UsageRangeSeries,
  range: Pick<UsageRangeResponse, "range_start" | "range_end" | "granularity" | "timezone">,
): Array<RangeTrendPoint> {
  const byKey = new Map<string, UsageRangePoint>();
  for (const point of series.points) {
    byKey.set(range.granularity === "hour" ? point.start : point.date, point);
  }

  if (range.granularity === "hour") {
    const points: Array<RangeTrendPoint> = [];
    const start = Date.parse(range.range_start);
    const end = Date.parse(range.range_end);
    for (let timestamp = start; timestamp < end; timestamp += HOUR_MS) {
      const key = utcSecondIso(new Date(timestamp));
      const observed = byKey.get(key);
      points.push({
        ...(observed
          ? trendPoint(observed)
          : { key, requests: null, input: null, output: null, cacheHitRate: null, value: null }),
        label: hourLabel(key, range.timezone),
      });
    }
    return points;
  }

  const startDate = localDateInTimeZone(range.range_start, range.timezone);
  const endDate = localDateInTimeZone(
    new Date(Date.parse(range.range_end) - 1).toISOString(),
    range.timezone,
  );
  const points: Array<RangeTrendPoint> = [];
  for (
    let day = Date.parse(`${startDate}T00:00:00Z`);
    day <= Date.parse(`${endDate}T00:00:00Z`);
    day += 86_400_000
  ) {
    const date = new Date(day).toISOString().slice(0, 10);
    const observed = byKey.get(date);
    points.push({
      ...(observed
        ? trendPoint(observed)
        : {
            key: date,
            requests: null,
            input: null,
            output: null,
            cacheHitRate: null,
            value: null,
          }),
      label: dayLabel(date),
    });
  }
  return points;
}

export function formatCacheHitRate(rate: number | null): string {
  if (rate === null) {
    return "—";
  }
  const percent = Math.round(rate * 1000) / 10;
  return `${Number.isInteger(percent) ? percent.toFixed(0) : percent.toFixed(1)}%`;
}

export function rangeWindowHoursLabel(window: UsageRangeWindow): string {
  const hours = usageRangeHours(window);
  return `${hours} hourly ${hours === 1 ? "bucket" : "buckets"}`;
}

export function estimateValue(
  rows: ReadonlyArray<Pick<UsageBreakdownRow, "unit_count" | "valuation">>,
) {
  let usd: number | null = null;
  let priced = 0;
  let requests = 0;
  let excluded = 0;
  const missing = new Set<string>();
  for (const row of rows) {
    requests += row.unit_count;
    if (!row.valuation) {
      continue;
    }
    if (row.valuation.usd !== null) {
      usd = (usd ?? 0) + row.valuation.usd;
    }
    priced += row.valuation.priced;
    excluded += row.valuation.excluded ?? 0;
    for (const model of row.valuation.missing) {
      missing.add(model);
    }
  }
  return { usd, priced, requests, excluded, missing: [...missing].sort() };
}

export function estimateLabel(
  value: Pick<ReturnType<typeof estimateValue>, "usd" | "priced" | "requests"> & {
    excluded?: number | undefined;
  },
): string {
  const amount = formatWholeUsd(value.usd);
  return value.usd !== null && value.priced < value.requests - (value.excluded ?? 0)
    ? amount + " subtotal"
    : amount;
}

export type NumberMode = "compact" | "exact";

export type CountedColumn =
  | "input_counted"
  | "cached_counted"
  | "uncached_counted"
  | "cache_write_counted"
  | "output_counted"
  | "reasoning_counted";

export const TOKEN_COLUMNS: ReadonlyArray<{
  value: UsageTokenColumn;
  counted: CountedColumn;
  label: string;
}> = [
  { value: "input_tokens", counted: "input_counted", label: "Input" },
  { value: "cached_tokens", counted: "cached_counted", label: "Cached" },
  { value: "uncached_tokens", counted: "uncached_counted", label: "Uncached" },
  { value: "cache_write_tokens", counted: "cache_write_counted", label: "Cache write" },
  { value: "output_tokens", counted: "output_counted", label: "Output" },
  { value: "reasoning_tokens", counted: "reasoning_counted", label: "Reasoning" },
];

export interface TokenAggregate {
  value: number | null;
  counted: number;
  units: number;
}

export interface UsageGroupFields {
  account?: string | null | undefined;
  key: string;
  source: string;
  accountingBasis: string;
  unitKind: string;
  requests: number;
  gaps: number;
  input: TokenAggregate;
  cached: TokenAggregate;
  output: TokenAggregate;
  reasoning: TokenAggregate;
}

export interface UsageGroup<Row> extends UsageGroupFields {
  rows: Array<Row>;
}

export type BreakdownGroup = UsageGroup<UsageBreakdownRow>;

export function formatMetric(value: number, mode: NumberMode): string {
  return mode === "compact" ? formatCompactNumber(value) : formatNumber(value);
}

export function formatCoverageTag(counted: number, total: number): string {
  if (total <= 0) {
    return "";
  }
  if (total < 1000) {
    return `${formatNumber(counted)}/${formatNumber(total)}`;
  }
  return `${Math.round((counted / total) * 1000) / 10}%`;
}

export function isAggregatePartial(aggregate: TokenAggregate): boolean {
  return aggregate.counted < aggregate.units;
}

export function aggregateTitle(aggregate: TokenAggregate, unit = "requests"): string {
  const titleParts = [formatNumber(aggregate.value ?? 0)];
  if (isAggregatePartial(aggregate)) {
    titleParts.push(`${formatNumber(aggregate.counted)}/${formatNumber(aggregate.units)} ${unit}`);
  }
  return titleParts.join(" · ");
}

export function aggregateToken<T extends UsageCounters>(
  rows: ReadonlyArray<T>,
  column: UsageTokenColumn,
  counted: CountedColumn,
): TokenAggregate {
  let value: number | null = null;
  let countedTotal = 0;
  let units = 0;
  for (const row of rows) {
    units += row.unit_count;
    countedTotal += row[counted];
    const cell = row[column];
    if (cell !== null) {
      value = (value ?? 0) + cell;
    }
  }
  return { value, counted: countedTotal, units };
}

type Dimension = "actor" | "model" | "effort";

export interface BreakdownNode extends UsageCounters {
  estimate: ReturnType<typeof estimateValue>;
  id: string;
  label: string;
  dimension: Dimension;
  subRows?: Array<BreakdownNode>;
  effortBadge?: string;
}

export function buildBreakdownTree(
  rows: ReadonlyArray<UsageBreakdownRow>,
  primary: "actor" | "model",
) {
  const dimensions: Array<Dimension> =
    primary === "actor" ? ["actor", "model"] : ["model", "actor"];

  function groupLevel(
    items: ReadonlyArray<UsageBreakdownRow>,
    path: Array<string>,
    dimension: Dimension,
  ): Array<BreakdownNode> {
    const buckets = new Map<string, [UsageBreakdownRow, ...Array<UsageBreakdownRow>]>();
    for (const row of items) {
      const key =
        dimension === "actor" ? JSON.stringify([row.actor_kind, row.actor_id]) : row[dimension];
      const bucket = buckets.get(key);
      if (bucket) {
        bucket.push(row);
      } else {
        buckets.set(key, [row]);
      }
    }
    return Array.from(buckets, ([key, bucket]) => {
      const first = bucket[0];
      const nodePath = [...path, key];
      const node: BreakdownNode = {
        ...first,
        estimate: estimateValue(bucket),
        id: JSON.stringify(nodePath),
        dimension,
        label: dimension === "actor" ? first.actor_id : first[dimension] || "—",
        unit_count: 0,
        coverage_gaps: 0,
      };
      for (const row of bucket) {
        node.unit_count += row.unit_count;
        node.coverage_gaps += row.coverage_gaps;
      }
      for (const column of TOKEN_COLUMNS) {
        const metric = aggregateToken(bucket, column.value, column.counted);
        node[column.value] = metric.value;
        node[column.counted] = metric.counted;
      }
      const next = dimensions[nodePath.length];
      if (next) {
        node.subRows = groupLevel(bucket, nodePath, next);
      } else if (dimension !== "effort") {
        if (bucket.some((row) => row.effort !== first.effort)) {
          node.subRows = groupLevel(bucket, nodePath, "effort");
        } else if (first.effort) {
          node.effortBadge = first.effort;
        }
      }
      return node;
    });
  }
  return groupLevel(rows, [], primary);
}

function groupKey(row: {
  account?: string | null | undefined;
  source: string;
  accounting_basis: string;
  unit_kind: string;
}): string {
  return `${row.source}\u0000${row.account ?? ""}\u0000${row.accounting_basis}\u0000${row.unit_kind}`;
}

function emptyGroup<Row>(row: {
  account?: string | null | undefined;
  source: string;
  accounting_basis: string;
  unit_kind: string;
}): UsageGroup<Row> {
  return {
    account: row.account,
    key: groupKey(row),
    source: row.source,
    accountingBasis: row.accounting_basis,
    unitKind: row.unit_kind,
    requests: 0,
    gaps: 0,
    input: { value: null, counted: 0, units: 0 },
    cached: { value: null, counted: 0, units: 0 },
    output: { value: null, counted: 0, units: 0 },
    reasoning: { value: null, counted: 0, units: 0 },
    rows: [],
  };
}

function populateMetrics<Row extends UsageCounters & { coverage_gaps: number }>(
  group: UsageGroup<Row>,
): void {
  group.requests = group.rows.reduce((total, row) => total + row.unit_count, 0);
  group.gaps = group.rows.reduce((total, row) => total + row.coverage_gaps, 0);
  group.input = aggregateToken(group.rows, "input_tokens", "input_counted");
  group.cached = aggregateToken(group.rows, "cached_tokens", "cached_counted");
  group.output = aggregateToken(group.rows, "output_tokens", "output_counted");
  group.reasoning = aggregateToken(group.rows, "reasoning_tokens", "reasoning_counted");
}

function compareSources(left: string, right: string, resolve?: UsagePresentationResolver): number {
  const leftOrder = resolve?.(left)?.order ?? Number.MAX_SAFE_INTEGER;
  const rightOrder = resolve?.(right)?.order ?? Number.MAX_SAFE_INTEGER;
  return leftOrder - rightOrder || left.localeCompare(right);
}

function sortGroups<Row>(
  groups: Array<UsageGroup<Row>>,
  resolve?: UsagePresentationResolver,
): Array<UsageGroup<Row>> {
  return [...groups].sort(
    (left, right) =>
      compareSources(left.source, right.source, resolve) ||
      left.accountingBasis.localeCompare(right.accountingBasis) ||
      left.unitKind.localeCompare(right.unitKind),
  );
}

function groupUsageRows<
  Row extends UsageCounters & {
    source: string;
    accounting_basis: string;
    unit_kind: string;
    coverage_gaps: number;
  },
>(
  rows: ReadonlyArray<Row>,
  compareRows?: (left: Row, right: Row) => number,
  resolve?: UsagePresentationResolver,
): Array<UsageGroup<Row>> {
  const groups = new Map<string, UsageGroup<Row>>();
  for (const row of rows) {
    const key = groupKey(row);
    const group = groups.get(key) ?? emptyGroup<Row>(row);
    group.rows.push(row);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    if (compareRows) {
      group.rows.sort(compareRows);
    }
    populateMetrics(group);
  }
  return sortGroups([...groups.values()], resolve);
}

/**
 * Summarizes rows by source, accounting basis, and unit kind without imposing a
 * row order, so compact overview cards share the usage view's accounting.
 */
export function summarizeUsageRows<
  Row extends UsageCounters & {
    source: string;
    accounting_basis: string;
    unit_kind: string;
    coverage_gaps: number;
  },
>(rows: ReadonlyArray<Row>, resolve?: UsagePresentationResolver): Array<UsageGroup<Row>> {
  return groupUsageRows(rows, undefined, resolve).sort((left, right) =>
    compareSources(left.source, right.source, resolve),
  );
}

export function groupBreakdownRows(
  rows: ReadonlyArray<UsageBreakdownRow>,
  resolve?: UsagePresentationResolver,
): Array<BreakdownGroup> {
  return groupUsageRows(
    rows,
    (left, right) =>
      (right.input_tokens ?? -1) - (left.input_tokens ?? -1) ||
      right.unit_count - left.unit_count ||
      left.actor_id.localeCompare(right.actor_id) ||
      left.model.localeCompare(right.model),
    resolve,
  );
}

export interface CoverageSummary {
  requests: number;
  gaps: number;
  minCounted: number;
  percent: number;
  isPartial: boolean;
}

/**
 * Sources with optional upstream counters use `coverage_gaps`; the rest keep
 * their per-column basis. Unknown sources fall back to the column basis.
 */
export function overallCoverageBasis(presentation?: UsageSourcePresentation | null): CoverageBasis {
  return presentation?.coverageBasis ?? "columns";
}

/**
 * Computes the shared coverage boundary. On the default column basis, only
 * reported token columns constrain metered units, and coverage gaps count
 * towards incompleteness even when every reported column is fully metered.
 * The gaps basis uses only `coverage_gaps`, so an optional counter can stay
 * individually partial without lowering overall inference coverage.
 */
export function coverageSummary(
  requests: number,
  gaps: number,
  aggregates: ReadonlyArray<TokenAggregate>,
  basis: CoverageBasis = "columns",
): CoverageSummary | null {
  if (requests === 0) {
    return null;
  }
  if (basis === "gaps") {
    if (gaps === 0) {
      return null;
    }
    const metered = Math.max(requests - gaps, 0);
    return {
      requests,
      gaps,
      minCounted: metered,
      percent: Math.round((metered / requests) * 1000) / 10,
      isPartial: true,
    };
  }
  const reportedCounteds = aggregates.flatMap((aggregate) =>
    aggregate.value !== null ? [aggregate.counted] : [],
  );
  const minCounted = reportedCounteds.length > 0 ? Math.min(...reportedCounteds) : requests;
  if (minCounted >= requests && gaps === 0) {
    return null;
  }
  return {
    requests,
    gaps,
    minCounted,
    percent: Math.round((minCounted / requests) * 1000) / 10,
    isPartial: minCounted < requests,
  };
}

export function meteredCaption(
  requests: number,
  gaps: number,
  aggregates: ReadonlyArray<TokenAggregate>,
  {
    includeGapsWhenPartial = true,
    mentionZeroGaps = true,
    basis = "columns",
    unit = "requests",
  }: {
    includeGapsWhenPartial?: boolean;
    mentionZeroGaps?: boolean;
    basis?: CoverageBasis;
    unit?: string;
  } = {},
): { text: string; title: string } | null {
  const coverage = coverageSummary(requests, gaps, aggregates, basis);
  if (coverage === null) {
    return null;
  }
  const gapsText = `${formatNumber(coverage.gaps)} gap${coverage.gaps === 1 ? "" : "s"}`;
  const text =
    coverage.gaps > 0 && !coverage.isPartial
      ? gapsText
      : coverage.gaps > 0 && includeGapsWhenPartial
        ? `${coverage.percent}% metered · ${gapsText}`
        : `${coverage.percent}% metered`;
  return {
    text,
    title: `${formatNumber(coverage.minCounted)} of ${formatNumber(coverage.requests)} ${unit} reported tokens${
      mentionZeroGaps || coverage.gaps > 0 ? ` (${formatNumber(coverage.gaps)} uncounted)` : ""
    }`,
  };
}
