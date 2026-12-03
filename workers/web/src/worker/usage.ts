import {
  USAGE_TOKEN_COLUMNS,
  bucketAttributionForHourlyRange,
  bucketAttributionForRange,
  cacheHitRate,
  monthRangeUtc,
  rollingHourRangeUtc,
  usageRangeHours,
  utcSecondIso,
} from "@bilan/shared";
import type {
  MonthlyUsage,
  UsageBreakdownRow,
  UsageCounters,
  UsageRangePoint,
  UsageRangeResponse,
  UsageRangeSeries,
  UsageRangeWindow,
  UsageTokenColumn,
  UsageValuation,
} from "@bilan/shared";
import { usageBuckets } from "@bilan/shared/db";
import type { BilanDb } from "@bilan/shared/db";
import { and, asc, gt, gte, lt, lte, max, sql } from "drizzle-orm";

import { subscriptionPlugin } from "../plugins";
import { accountUsageFilter } from "./account-attribution";
import { loadRateBook } from "./rates";
import type { ValueBucket } from "./rates";
import { ageSeconds } from "./time";

interface UsageAggregateRow {
  account: string | null;
  source: string;
  accounting_basis: string;
  unit_kind: string;
  actor_kind: string;
  actor_id: string;
  model: string;
  effort: string;
  unit_count: number;
  coverage_gaps: number;
  input_tokens: number | null;
  input_counted: number;
  cached_tokens: number | null;
  cached_counted: number;
  uncached_tokens: number | null;
  uncached_counted: number;
  cache_write_tokens: number | null;
  cache_write_counted: number;
  output_tokens: number | null;
  output_counted: number;
  reasoning_tokens: number | null;
  reasoning_counted: number;
}

interface UsageBucketRow extends UsageAggregateRow {
  bucket_start: string;
}

const USAGE_STALE_AFTER_SECONDS = 2 * 60 * 60;

const TOKEN_COUNTED_COLUMNS = {
  input_tokens: "input_counted",
  cached_tokens: "cached_counted",
  uncached_tokens: "uncached_counted",
  cache_write_tokens: "cache_write_counted",
  output_tokens: "output_counted",
  reasoning_tokens: "reasoning_counted",
} as const;

function withCompleteness<T extends UsageCounters>(
  row: T,
): T & { is_partial: boolean; partial_columns: Array<UsageTokenColumn> } {
  const partialColumns = USAGE_TOKEN_COLUMNS.filter(
    (column) => row[TOKEN_COUNTED_COLUMNS[column]] < row.unit_count,
  );
  return {
    ...row,
    partial_columns: [...partialColumns],
    is_partial: row.coverage_gaps > 0 || partialColumns.length > 0,
  };
}

function emptyUsageCounters(): UsageCounters {
  return {
    unit_count: 0,
    coverage_gaps: 0,
    input_tokens: null,
    input_counted: 0,
    cached_tokens: null,
    cached_counted: 0,
    uncached_tokens: null,
    uncached_counted: 0,
    cache_write_tokens: null,
    cache_write_counted: 0,
    output_tokens: null,
    output_counted: 0,
    reasoning_tokens: null,
    reasoning_counted: 0,
  };
}

function addUsageCounters(target: UsageCounters, source: UsageCounters): void {
  target.unit_count += source.unit_count;
  target.coverage_gaps += source.coverage_gaps;
  for (const column of USAGE_TOKEN_COLUMNS) {
    const value = source[column];
    if (value !== null) {
      target[column] = (target[column] ?? 0) + value;
    }
    target[TOKEN_COUNTED_COLUMNS[column]] += source[TOKEN_COUNTED_COLUMNS[column]];
  }
}

function normalizeUsageBucket(row: UsageBucketRow): UsageBucketRow {
  const plugin = subscriptionPlugin(row.source);
  const normalized = plugin?.usage.normalizeUsage?.(row);
  return normalized ? { ...row, ...normalized } : row;
}

async function loadUsageBuckets(database: BilanDb, range: { start: string; end: string }) {
  const rows = await database
    .select({
      bucket_start: usageBuckets.bucketStart,
      source: usageBuckets.source,
      account: sql<string | null>`CASE WHEN ${accountUsageFilter} THEN ${usageBuckets.account} END`,
      accounting_basis: usageBuckets.accountingBasis,
      unit_kind: usageBuckets.unitKind,
      actor_kind: usageBuckets.actorKind,
      actor_id: usageBuckets.actorId,
      model: usageBuckets.model,
      effort: usageBuckets.effort,
      unit_count: usageBuckets.unitCount,
      coverage_gaps: usageBuckets.coverageGaps,
      input_tokens: usageBuckets.inputTokens,
      input_counted: usageBuckets.inputCounted,
      cached_tokens: usageBuckets.cachedTokens,
      cached_counted: usageBuckets.cachedCounted,
      uncached_tokens: usageBuckets.uncachedTokens,
      uncached_counted: usageBuckets.uncachedCounted,
      cache_write_tokens: usageBuckets.cacheWriteTokens,
      cache_write_counted: usageBuckets.cacheWriteCounted,
      output_tokens: usageBuckets.outputTokens,
      output_counted: usageBuckets.outputCounted,
      reasoning_tokens: usageBuckets.reasoningTokens,
      reasoning_counted: usageBuckets.reasoningCounted,
    })
    .from(usageBuckets)
    .where(
      and(
        gte(usageBuckets.bucketStart, range.start),
        lt(usageBuckets.bucketStart, range.end),
        gt(usageBuckets.unitCount, 0),
      ),
    )
    .orderBy(
      asc(usageBuckets.source),
      asc(usageBuckets.actorKind),
      asc(usageBuckets.actorId),
      asc(usageBuckets.model),
      asc(usageBuckets.effort),
      asc(usageBuckets.accountingBasis),
      asc(usageBuckets.unitKind),
    );
  return rows.map(normalizeUsageBucket);
}

function emptyValuation(): UsageValuation {
  return { usd: null, priced: 0, missing: [] };
}

function addBucketValue(value: UsageValuation, bucket: UsageBucketRow, price: ValueBucket): void {
  const { usd, missing, excluded } = price(bucket);
  if (missing) {
    const model = bucket.model || "unknown";
    if (!value.missing.includes(model)) {
      value.missing.push(model);
    }
  }
  if (usd !== null) {
    value.usd = (value.usd ?? 0) + usd;
  }
  if (excluded) {
    value.excluded = (value.excluded ?? 0) + bucket.unit_count;
  } else if (usd !== null) {
    value.priced += bucket.unit_count;
  }
}

function breakdownRows(
  buckets: Array<UsageBucketRow>,
  price: ValueBucket,
): Array<UsageBreakdownRow> {
  const groups = new Map<string, UsageAggregateRow & { valuation: UsageValuation }>();
  for (const bucket of buckets) {
    const key = [
      bucket.source,
      bucket.account,
      bucket.actor_kind,
      bucket.actor_id,
      bucket.model,
      bucket.effort,
      bucket.accounting_basis,
      bucket.unit_kind,
    ].join("\u0000");
    let group = groups.get(key);
    if (!group) {
      const { bucket_start: _start, ...row } = bucket;
      group = { ...row, ...emptyUsageCounters(), valuation: emptyValuation() };
      groups.set(key, group);
    }
    addUsageCounters(group, bucket);
    addBucketValue(group.valuation, bucket, price);
  }
  return Array.from(groups.values(), (group) => withCompleteness(group));
}

export async function getMonthlyUsage(
  database: BilanDb,
  timezone: string,
  month: string,
  now: Date,
): Promise<MonthlyUsage> {
  const range = monthRangeUtc(month, timezone);
  const attribution = bucketAttributionForRange(timezone, range);
  const nowIso = utcSecondIso(now);
  const [usage, latestPerSource, price] = await Promise.all([
    loadUsageBuckets(database, range),
    database
      .select({ source: usageBuckets.source, latest: max(usageBuckets.bucketStart) })
      .from(usageBuckets)
      .where(and(lte(usageBuckets.bucketStart, nowIso), gt(usageBuckets.unitCount, 0)))
      .groupBy(usageBuckets.source)
      .orderBy(asc(usageBuckets.source)),
    loadRateBook(database),
  ]);

  const rows: Array<UsageBreakdownRow> = breakdownRows(usage, price);
  const sourceFreshness = latestPerSource.map((row) => {
    const age = row.latest === null ? null : ageSeconds(now.getTime(), row.latest);
    return {
      source: row.source,
      latest_bucket_start: row.latest,
      data_age_seconds: age,
      is_stale: age === null || age > USAGE_STALE_AFTER_SECONDS,
    };
  });
  const latestBucketStart = sourceFreshness.reduce<string | null>((latest, source) => {
    if (source.latest_bucket_start === null) {
      return latest;
    }
    return latest === null || source.latest_bucket_start > latest
      ? source.latest_bucket_start
      : latest;
  }, null);
  const dataAge = latestBucketStart === null ? null : ageSeconds(now.getTime(), latestBucketStart);

  return {
    timezone,
    month,
    ...attribution,
    latest_bucket_start: latestBucketStart,
    data_age_seconds: dataAge,
    is_stale: dataAge === null || dataAge > USAGE_STALE_AFTER_SECONDS,
    source_freshness: sourceFreshness,
    rows,
  };
}

export async function getUsageRange(
  database: BilanDb,
  options: { timezone: string; window: UsageRangeWindow },
  now: Date = new Date(),
): Promise<UsageRangeResponse> {
  const { timezone, window } = options;
  const range = rollingHourRangeUtc(now, usageRangeHours(window));
  const granularity = window === "24h" ? "hour" : "day";
  const attribution =
    granularity === "day"
      ? bucketAttributionForHourlyRange(timezone, range)
      : { bucket_attribution: "exact" as const, bucket_attribution_note: null };
  // The range may contain hundreds of hours per source; reuse one formatter.
  const dateFormatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const [detail, price] = await Promise.all([
    loadUsageBuckets(database, range),
    loadRateBook(database),
  ]);

  interface PointAccumulator extends UsageCounters {
    account: string | null;
    valuation: UsageValuation;
    source: string;
    accounting_basis: string;
    unit_kind: string;
    start: string;
    date: string;
    includes_current_hour: boolean;
  }

  const points = new Map<string, PointAccumulator>();
  for (const row of detail) {
    const date = dateFormatter.format(new Date(row.bucket_start));
    const seriesKey = `${row.source}\u0000${row.account ?? ""}\u0000${row.accounting_basis}\u0000${row.unit_kind}`;
    const key =
      granularity === "hour"
        ? `${seriesKey}\u0000${row.bucket_start}`
        : `${seriesKey}\u0000${date}`;
    let point = points.get(key);
    if (!point) {
      point = {
        account: row.account,
        source: row.source,
        accounting_basis: row.accounting_basis,
        unit_kind: row.unit_kind,
        start: row.bucket_start,
        date,
        includes_current_hour: false,
        valuation: emptyValuation(),
        ...emptyUsageCounters(),
      };
      points.set(key, point);
    }
    if (row.bucket_start < point.start) {
      point.start = row.bucket_start;
    }
    point.includes_current_hour ||= row.bucket_start === range.current_hour_start;
    addUsageCounters(point, row);
    addBucketValue(point.valuation, row, price);
  }

  interface SeriesAccumulator {
    account: string | null;
    source: string;
    accounting_basis: string;
    unit_kind: string;
    points: Array<UsageRangePoint>;
    counters: UsageCounters;
    valuation: UsageValuation;
  }

  const seriesByKey = new Map<string, SeriesAccumulator>();
  for (const { source, account, accounting_basis, unit_kind, ...point } of points.values()) {
    const seriesKey = `${source}\u0000${account ?? ""}\u0000${accounting_basis}\u0000${unit_kind}`;
    let series = seriesByKey.get(seriesKey);
    if (!series) {
      series = {
        account,
        source,
        accounting_basis,
        unit_kind,
        points: [],
        counters: emptyUsageCounters(),
        valuation: emptyValuation(),
      };
      seriesByKey.set(seriesKey, series);
    }
    point.valuation.missing.sort();
    const complete = withCompleteness(point);
    series.points.push({
      ...point,
      cache_hit_rate: cacheHitRate(point, subscriptionPlugin(source)?.usage.tokenAccounting),
      is_partial: complete.is_partial,
      partial_columns: complete.partial_columns,
    });
    addUsageCounters(series.counters, point);
    const { usd, priced, excluded, missing } = point.valuation;
    if (usd !== null) {
      series.valuation.usd = (series.valuation.usd ?? 0) + usd;
    }
    series.valuation.priced += priced;
    if (excluded !== undefined) {
      series.valuation.excluded = (series.valuation.excluded ?? 0) + excluded;
    }
    series.valuation.missing = [...new Set([...series.valuation.missing, ...missing])];
  }

  const series: Array<UsageRangeSeries> = [...seriesByKey.values()]
    .map((item) => {
      const complete = withCompleteness(item.counters);
      return {
        account: item.account,
        source: item.source,
        accounting_basis: item.accounting_basis,
        unit_kind: item.unit_kind,
        points: item.points.sort(
          (left, right) =>
            left.date.localeCompare(right.date) || left.start.localeCompare(right.start),
        ),
        totals: {
          ...item.counters,
          valuation: { ...item.valuation, missing: item.valuation.missing.sort() },
          cache_hit_rate: cacheHitRate(
            item.counters,
            subscriptionPlugin(item.source)?.usage.tokenAccounting,
          ),
          is_partial: complete.is_partial,
          partial_columns: complete.partial_columns,
        },
      };
    })
    .sort(
      (left, right) =>
        left.source.localeCompare(right.source) ||
        left.accounting_basis.localeCompare(right.accounting_basis) ||
        left.unit_kind.localeCompare(right.unit_kind),
    );

  return {
    generated_at: now.toISOString(),
    timezone,
    window,
    granularity,
    range_start: range.start,
    range_end: range.end,
    current_hour_start: range.current_hour_start,
    ...attribution,
    rows: breakdownRows(detail, price),
    series,
  };
}
