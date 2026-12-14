import { effectiveUsed, HOUR_MS } from "@bilan/shared";
import type {
  QuotaReset,
  QuotaSeriesIdentity,
  WeeklyQuotaInput,
  WeeklyQuotaInterval,
  WeeklyQuotaResponse,
} from "@bilan/shared";
import {
  quotaObservations as observations,
  quotaWindows as windows,
  usageBuckets as usageTable,
  usageIntervalTotals,
} from "@bilan/shared/db";
import type { BilanDb } from "@bilan/shared/db";
import { and, asc, desc, eq, gt, gte, isNotNull, lt, lte, notInArray, or, sql } from "drizzle-orm";

import { subscriptionPlugin } from "../../plugins";
import { dashboardAccountLabels, publicQuotaSeries } from "../dashboard-accounts";
import {
  DAY_MS,
  detectQuotaReset,
  filterStaleSnapshotReplays,
  ingestedEpoch,
  observationIdentity,
  observationWindowJoin,
  quotaSeriesKey,
  sampledEpoch,
  sampleFields,
  validObservations,
  weeklyWindow,
} from "./observations";
import type { QuotaSample } from "./observations";
import { weeklyUsage } from "./weekly-usage";
import { loadRateBook } from "../rates";
import type { ValueBucket } from "../rates";

type Usage = Awaited<ReturnType<typeof weeklyUsage>>[number];

interface IntervalBucket {
  source: string;
  model: string;
  bucket_start: string;
  unit_kind: string;
  unit_count: number;
  priceable_flag?: number;
  input_tokens: number | null;
  input_counted: number;
  cached_tokens: number | null;
  cached_counted: number;
  cache_write_tokens: number | null;
  cache_write_counted: number;
  output_tokens: number | null;
  output_counted: number;
}

interface IntervalTotalRow {
  producer_id: string;
  source: string;
  account: string;
  model: string;
  unit_kind: string;
  accounting_basis: string;
  interval_start: string;
  interval_end: string;
  bucket_start: string;
  priceable_flag: number;
  unit_count: number;
  coverage_gaps: number;
  input_tokens: number | null;
  input_counted: number;
  cached_tokens: number | null;
  cached_counted: number;
  cache_write_tokens: number | null;
  cache_write_counted: number;
  output_tokens: number | null;
  output_counted: number;
}

interface Interval {
  start: QuotaSample;
  end: QuotaSample;
  startUsed: number;
  endUsed: number;
  exhaustedAt: number | null;
  /** Last valid reading strictly below 100% before the first 100% reading. */
  preExhaustionAt: string | null;
  preExhaustionUsed: number | null;
  samples: Array<QuotaSample>;
  nextReset: boolean;
  previousReset: QuotaReset | null;
}

function splitIntervals(
  identity: QuotaSeriesIdentity,
  samples: Array<QuotaSample>,
): Array<Interval> {
  const intervals: Array<Interval> = [];
  let interval: Interval | undefined;
  for (const sample of samples) {
    const used = effectiveUsed(sample);
    if (used === null) {
      continue;
    }
    const reset = interval ? detectQuotaReset(identity, "7d", interval.end, sample) : null;
    if (!interval || reset) {
      if (interval) {
        interval.nextReset = true;
      }
      interval = {
        start: sample,
        end: sample,
        startUsed: used,
        endUsed: used,
        exhaustedAt:
          identity.source === "codex" && used === 100 ? Date.parse(sample.sampled_at) : null,
        preExhaustionAt: null,
        preExhaustionUsed: null,
        samples: [sample],
        nextReset: false,
        previousReset: reset,
      };
      intervals.push(interval);
      continue;
    }
    if (identity.source === "codex" && used === 100 && interval.exhaustedAt === null) {
      // Freeze the projection at the last reading below full; everything after
      // the first 100% reading is extra credit.
      interval.exhaustedAt = Date.parse(sample.sampled_at);
      interval.preExhaustionAt = interval.end.sampled_at;
      interval.preExhaustionUsed = interval.endUsed;
    }
    interval.samples.push(sample);
    interval.end = sample;
    interval.endUsed = used;
  }
  return intervals;
}

interface Coverage {
  units: number;
  pricedUnits: number;
  models: Map<string, number>;
}

interface InteriorBasis {
  start: string;
  end: string;
  percent: number;
  alignedFull: boolean;
}

/**
 * Ordinary hourly data can establish an exact interior basis when two adjacent
 * raw readings with the same percentage bracket an hour boundary and the
 * readings are monotone over the interval (so a plateau fixes the boundary
 * value). This is a matched numerator/denominator segment, not a lower bound.
 * With monotone readings, the widest eligible pair is the first and last
 * trusted boundary.
 */
function trustedInteriorBasis(interval: Interval): InteriorBasis | null {
  const exhaustionAt = interval.preExhaustionAt;
  if (exhaustionAt === null) {
    return null;
  }
  const start = Date.parse(interval.start.sampled_at);
  const end = Date.parse(exhaustionAt);
  const samples = interval.samples
    .map((sample) => ({ at: Date.parse(sample.sampled_at), used: effectiveUsed(sample) }))
    .filter(
      (sample): sample is { at: number; used: number } =>
        sample.used !== null && sample.at >= start && sample.at <= end,
    );
  if (samples.length < 2) {
    return null;
  }
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1];
    const current = samples[index];
    if (!previous || !current || current.used < previous.used) {
      return null;
    }
  }
  let first: { at: number; used: number } | null = null;
  let last: { at: number; used: number } | null = null;
  let index = 0;
  for (let boundary = Math.ceil(start / HOUR_MS) * HOUR_MS; boundary <= end; boundary += HOUR_MS) {
    while (index < samples.length) {
      const sample = samples[index];
      if (!sample || sample.at > boundary) {
        break;
      }
      index += 1;
    }
    const previous = samples[index - 1];
    const next = samples[index];
    let used: number | null = null;
    if (previous && previous.at === boundary) {
      used = previous.used;
    } else if (previous && next && previous.used === next.used) {
      used = previous.used;
    }
    if (used !== null) {
      const point = { at: boundary, used };
      if (first === null) {
        first = point;
      }
      last = point;
    }
  }
  if (first === null || last === null || last.used - first.used < 10) {
    return null;
  }
  return {
    start: new Date(first.at).toISOString(),
    end: new Date(last.at).toISOString(),
    percent: last.used - first.used,
    alignedFull: first.at === start && last.at === end,
  };
}

function intervalTotalsKey(source: string, account: string, start: string, end: string) {
  return `${source}\u0000${account}\u0000${start}\u0000${end}`;
}

function matchedIntervalBuckets(
  identity: QuotaSeriesIdentity,
  interval: Interval,
  totalsByInterval: Map<string, Array<IntervalTotalRow>>,
  producersByAccount: Map<string, Array<{ producerId: string; bucketStart: number }>>,
): Array<IntervalBucket> | null {
  if (interval.preExhaustionAt === null) {
    return null;
  }
  const rows = totalsByInterval.get(
    intervalTotalsKey(
      identity.source,
      identity.account,
      interval.start.sampled_at,
      interval.preExhaustionAt,
    ),
  );
  if (!rows || rows.length === 0) {
    return null;
  }
  // Do not infer missing producers from rows that happened to be uploaded.
  const start = Date.parse(interval.start.sampled_at);
  const end = Date.parse(interval.preExhaustionAt);
  const expected = new Set(
    (producersByAccount.get(identity.account) ?? [])
      .filter((item) => item.bucketStart + HOUR_MS > start && item.bucketStart <= end)
      .map((item) => item.producerId),
  );
  const actual = new Set(rows.map((row) => row.producer_id));
  for (const producerId of expected) {
    if (!actual.has(producerId)) {
      return null;
    }
  }
  // intervalValue prices each row separately, preserving its priceable flag.
  return rows;
}

function intervalValue(
  interval: Interval,
  hourlyBuckets: Array<IntervalBucket>,
  matchedBuckets: Array<IntervalBucket> | null,
  value: ValueBucket,
  inProgress: boolean,
): WeeklyQuotaInterval {
  const coverage = new Map<string, Coverage>();
  const missing = new Set<string>();
  let usd: number | null = null;
  let hasExcludedUsage = false;
  const valueByModel = new Map<string, number>();
  const exhausted = interval.exhaustedAt !== null;
  const used = Math.max(0, interval.endUsed - interval.startUsed);
  const exhaustionBasis =
    exhausted && interval.preExhaustionAt !== null && interval.preExhaustionUsed !== null
      ? {
          at: interval.preExhaustionAt,
          percent: Math.max(0, interval.preExhaustionUsed - interval.startUsed),
        }
      : null;
  const interior = exhausted ? trustedInteriorBasis(interval) : null;
  let basis: number | null;
  let basisStart: string | null;
  let basisEnd: string | null;
  let projectionSource: WeeklyQuotaInterval["projection_source"];
  if (!exhausted) {
    basis = used;
    basisStart = interval.start.sampled_at;
    basisEnd = interval.end.sampled_at;
    projectionSource = "cycle";
  } else if (exhaustionBasis === null) {
    basis = null;
    basisStart = null;
    basisEnd = null;
    projectionSource = "unavailable";
  } else if (matchedBuckets !== null && exhaustionBasis.percent >= 10) {
    // Replayed S to L is the first choice.
    basis = exhaustionBasis.percent;
    basisStart = interval.start.sampled_at;
    basisEnd = exhaustionBasis.at;
    projectionSource = "interval_totals";
  } else if (interior !== null) {
    // A trustworthy aligned interior span from ordinary hourly data.
    basis = interior.percent;
    basisStart = interior.start;
    basisEnd = interior.end;
    projectionSource = interior.alignedFull ? "hourly_aligned" : "hourly_interior";
  } else if (exhaustionBasis.percent >= 10) {
    basis = exhaustionBasis.percent;
    basisStart = interval.start.sampled_at;
    basisEnd = exhaustionBasis.at;
    projectionSource = "hourly_fallback";
  } else {
    basis = exhaustionBasis.percent;
    basisStart = interval.start.sampled_at;
    basisEnd = exhaustionBasis.at;
    projectionSource = "unavailable";
  }

  const add = (bucket: IntervalBucket) => {
    const price = value(bucket);
    if (price.excluded) {
      hasExcludedUsage = true;
      return;
    }
    const key = bucket.unit_kind;
    let group = coverage.get(key);
    if (!group) {
      group = { units: 0, pricedUnits: 0, models: new Map() };
      coverage.set(key, group);
    }
    group.units += bucket.unit_count;
    group.models.set(bucket.model, (group.models.get(bucket.model) ?? 0) + bucket.unit_count);
    if (price.missing) {
      missing.add(bucket.model);
    }
    if (price.usd !== null) {
      usd = (usd ?? 0) + price.usd;
      group.pricedUnits += bucket.unit_count;
      valueByModel.set(bucket.model, (valueByModel.get(bucket.model) ?? 0) + price.usd);
    }
  };

  const start = Date.parse(interval.start.sampled_at);
  const end = Date.parse(interval.end.sampled_at);
  const startHour = Math.floor(start / HOUR_MS) * HOUR_MS;
  const sameHour = startHour === Math.floor(end / HOUR_MS) * HOUR_MS;
  const min = sameHour ? startHour : start;
  const prior = interval.previousReset ? Date.parse(interval.previousReset.window_start) : null;

  if (exhausted) {
    if (projectionSource === "interval_totals" && matchedBuckets !== null) {
      for (const bucket of matchedBuckets) {
        add(bucket);
      }
    } else if (basisStart !== null && basisEnd !== null) {
      const basisStartMs = Date.parse(basisStart);
      const basisEndMs = Date.parse(basisEnd);
      const matchedHours =
        projectionSource === "hourly_aligned" || projectionSource === "hourly_interior";
      for (const bucket of hourlyBuckets) {
        const hour = Date.parse(bucket.bucket_start);
        const hourEnd = hour + HOUR_MS;
        if (
          hour < min ||
          (interval.nextReset && hourEnd > end) ||
          (prior !== null && hour < start && hourEnd > prior)
        ) {
          continue;
        }
        if (matchedHours) {
          if (hour < basisStartMs || hour >= basisEndMs) {
            continue;
          }
        } else if (hourEnd > basisEndMs) {
          continue;
        }
        add(bucket);
      }
    }
  } else if (start < end && (!sameHour || used > 0)) {
    for (const bucket of hourlyBuckets) {
      const hour = Date.parse(bucket.bucket_start);
      const hourEnd = hour + HOUR_MS;
      if (
        hour < min ||
        (interval.nextReset && hourEnd > end) ||
        (prior !== null && hour < start && hourEnd > prior)
      ) {
        continue;
      }
      add(bucket);
    }
  }

  // Accounting bases with the same unit are additive. When different units
  // coexist, require the pricing threshold in each rather than adding them.
  let ratio = coverage.size ? 1 : null;
  const models = new Map<string, number>();
  for (const group of coverage.values()) {
    ratio = Math.min(ratio ?? 1, group.pricedUnits / group.units);
    if (usd === null) {
      for (const [model, units] of group.models) {
        models.set(model, (models.get(model) ?? 0) + units / group.units / coverage.size);
      }
    }
  }
  if (usd !== null) {
    for (const [model, amount] of valueByModel) {
      models.set(model, usd === 0 ? 0 : amount / usd);
    }
  }

  let status: WeeklyQuotaInterval["status"];
  if (used < 10) {
    status = "insufficient_sample";
  } else if (exhausted && (basis === null || basis < 10)) {
    status = "insufficient_sample";
  } else if (exhausted && coverage.size === 0 && !hasExcludedUsage) {
    // Exhaustion left no definitely pre-exhaustion usage to measure.
    status = "insufficient_sample";
  } else if (ratio === null || ratio < 0.8) {
    status = "incomplete_pricing";
  } else if (ratio < 1 || projectionSource === "hourly_fallback") {
    status = "partial";
  } else {
    status = "ok";
  }

  const denominator = exhausted ? basis : used;
  return {
    started_at: interval.start.sampled_at,
    ended_at: interval.end.sampled_at,
    latest_resets_at: interval.end.resets_at,
    in_progress: inProgress,
    used_percent: used,
    started_by_reset: interval.previousReset
      ? { kind: interval.previousReset.kind, reset_scope: interval.previousReset.reset_scope }
      : null,
    observed_usd: usd ?? (coverage.size === 0 && hasExcludedUsage ? 0 : null),
    implied_weekly_usd:
      usd !== null &&
      denominator !== null &&
      denominator > 0 &&
      (status === "ok" || status === "partial")
        ? usd / (denominator / 100)
        : null,
    projection_basis_started_at: basisStart,
    projection_basis_ended_at: basisEnd,
    projection_basis_percent: basis,
    projection_source: projectionSource,
    projection_complete: !exhausted,
    priced_ratio: ratio,
    top_models: [...models]
      .sort(([a, left], [b, right]) => right - left || a.localeCompare(b))
      .slice(0, 3)
      .map(([model, share]) => ({ model, share })),
    unpriced_models: [...missing].sort(),
    status,
  };
}

function poolKey(source: string, account: string, pool: string | null) {
  return `${source}\u0000${account}\u0000${pool ?? ""}`;
}

export async function getWeeklyQuotaValue(
  database: BilanDb,
  { source, weeks }: WeeklyQuotaInput,
  now = new Date(),
): Promise<WeeklyQuotaResponse> {
  const plugin = subscriptionPlugin(source);
  const start = new Date(now.getTime() - weeks * 7 * DAY_MS);
  const unattributed = plugin?.usage.unattributedAccounts ?? [];
  const samples = await database
    .select({ ...observationIdentity, ...sampleFields })
    .from(observations)
    .innerJoin(windows, observationWindowJoin)
    .where(
      and(
        validObservations(start, now, source),
        weeklyWindow,
        unattributed.length === 0 ? undefined : notInArray(observations.account, [...unattributed]),
        or(isNotNull(windows.usedPercent), isNotNull(windows.remainingPercent)),
      ),
    )
    .orderBy(asc(sampledEpoch), desc(ingestedEpoch), desc(sql`${observations}.rowid`));
  const groups = new Map<string, { identity: QuotaSeriesIdentity; samples: Array<QuotaSample> }>();
  for (const { source, account, bucket_id, slot, ...sample } of samples) {
    const identity = { source, account, bucket_id, slot };
    const key = quotaSeriesKey(identity);
    const group = groups.get(key) ?? { identity, samples: [] };
    if (!groups.has(key)) {
      groups.set(key, group);
    }
    if (Date.parse(group.samples.at(-1)?.sampled_at ?? "") !== Date.parse(sample.sampled_at)) {
      group.samples.push(sample);
    }
  }
  const eligible = Array.from(groups.values(), ({ identity, samples }) => ({
    identity,
    intervals: splitIntervals(identity, filterStaleSnapshotReplays(identity.source, samples)),
  }));
  if (!eligible.length) {
    return { generated_at: now.toISOString(), series: [] };
  }
  const hasCodexExhaustion =
    source === "codex" &&
    eligible.some(({ intervals }) => intervals.some((interval) => interval.exhaustedAt !== null));
  const [usage, labels, value, totalRows, producerRows] = await Promise.all([
    weeklyUsage(database, source, start, now),
    dashboardAccountLabels(database, source),
    loadRateBook(database),
    hasCodexExhaustion
      ? database
          .select({
            producer_id: usageIntervalTotals.producerId,
            source: usageIntervalTotals.source,
            account: usageIntervalTotals.account,
            model: usageIntervalTotals.model,
            unit_kind: usageIntervalTotals.unitKind,
            accounting_basis: usageIntervalTotals.accountingBasis,
            interval_start: usageIntervalTotals.intervalStart,
            interval_end: usageIntervalTotals.intervalEnd,
            bucket_start: usageIntervalTotals.bucketStart,
            priceable_flag: usageIntervalTotals.priceableFlag,
            unit_count: usageIntervalTotals.unitCount,
            coverage_gaps: usageIntervalTotals.coverageGaps,
            input_tokens: usageIntervalTotals.inputTokens,
            input_counted: usageIntervalTotals.inputCounted,
            cached_tokens: usageIntervalTotals.cachedTokens,
            cached_counted: usageIntervalTotals.cachedCounted,
            cache_write_tokens: usageIntervalTotals.cacheWriteTokens,
            cache_write_counted: usageIntervalTotals.cacheWriteCounted,
            output_tokens: usageIntervalTotals.outputTokens,
            output_counted: usageIntervalTotals.outputCounted,
          })
          .from(usageIntervalTotals)
          .where(
            and(
              eq(usageIntervalTotals.source, source),
              gte(usageIntervalTotals.intervalEnd, start.toISOString()),
              lte(usageIntervalTotals.intervalStart, now.toISOString()),
            ),
          )
      : Promise.resolve([] as Array<IntervalTotalRow>),
    hasCodexExhaustion
      ? database
          .select({
            producerId: usageTable.producerId,
            account: usageTable.account,
            bucketStart: usageTable.bucketStart,
          })
          .from(usageTable)
          .where(
            and(
              eq(usageTable.source, source),
              gt(usageTable.unitCount, 0),
              gte(
                usageTable.bucketStart,
                new Date(Math.floor(start.getTime() / HOUR_MS) * HOUR_MS).toISOString(),
              ),
              lt(usageTable.bucketStart, now.toISOString()),
            ),
          )
          .groupBy(usageTable.producerId, usageTable.account, usageTable.bucketStart)
      : Promise.resolve([] as Array<{ producerId: string; account: string; bucketStart: string }>),
  ]);
  const totalsByInterval = new Map<string, Array<IntervalTotalRow>>();
  for (const row of totalRows) {
    const key = intervalTotalsKey(row.source, row.account, row.interval_start, row.interval_end);
    const rows = totalsByInterval.get(key);
    if (rows) {
      rows.push(row);
    } else {
      totalsByInterval.set(key, [row]);
    }
  }
  const producersByAccount = new Map<string, Array<{ producerId: string; bucketStart: number }>>();
  for (const row of producerRows) {
    const producers = producersByAccount.get(row.account);
    const item = { producerId: row.producerId, bucketStart: Date.parse(row.bucketStart) };
    if (producers) {
      producers.push(item);
    } else {
      producersByAccount.set(row.account, [item]);
    }
  }
  const byPool = new Map<string, Array<Usage>>();
  for (const bucket of usage) {
    const plugin = subscriptionPlugin(bucket.source);
    const pool = plugin?.quota.quotaPoolForModel?.(bucket.model) ?? null;
    // Unknown models in a pooled source stay out of every pool instead of
    // joining an unknown observation bucket through a shared null pool.
    if (plugin?.quota.quotaPoolForModel !== undefined && pool === null) {
      continue;
    }
    const key = poolKey(bucket.source, bucket.account, pool);
    const pooled = byPool.get(key);
    if (pooled) {
      pooled.push(bucket);
    } else {
      byPool.set(key, [bucket]);
    }
  }
  const series = eligible.map(({ identity, intervals }) => {
    const pooled = subscriptionPlugin(identity.source)?.quota.quotaPoolForModel !== undefined;
    // Observation windows already carry their literal bucket_id as the pool.
    const key = poolKey(identity.source, identity.account, pooled ? identity.bucket_id : null);
    const buckets = byPool.get(key) ?? [];
    let cursor = 0;
    return {
      ...identity,
      cycles: intervals.map((interval) => {
        const end = Date.parse(interval.end.sampled_at);
        const first = cursor;
        // Hand each hour to at most one interval. The interval then excludes hours
        // outside its observations or touching either reset gap.
        for (
          let bucket = buckets[cursor];
          bucket && Date.parse(bucket.bucket_start) < end;
          bucket = buckets[cursor]
        ) {
          cursor += 1;
        }
        const resetsAt = interval.end.resets_at;
        return intervalValue(
          interval,
          buckets.slice(first, cursor),
          matchedIntervalBuckets(identity, interval, totalsByInterval, producersByAccount),
          value,
          !interval.nextReset && resetsAt !== null && Date.parse(resetsAt) > now.getTime(),
        );
      }),
    };
  });
  return { generated_at: now.toISOString(), series: publicQuotaSeries(series, labels) };
}
