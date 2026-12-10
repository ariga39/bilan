import { effectiveUsed, HOUR_MS } from "@bilan/shared";
import type {
  QuotaReset,
  QuotaSeriesIdentity,
  WeeklyQuotaInput,
  WeeklyQuotaInterval,
  WeeklyQuotaResponse,
} from "@bilan/shared";
import { quotaObservations as observations, quotaWindows as windows } from "@bilan/shared/db";
import type { BilanDb } from "@bilan/shared/db";
import { and, asc, desc, isNotNull, notInArray, or, sql } from "drizzle-orm";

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

interface Interval {
  start: QuotaSample;
  end: QuotaSample;
  startUsed: number;
  endUsed: number;
  exhaustedAt: number | null;
  /** Last valid reading strictly below 100% before the first 100% reading. */
  preExhaustionAt: number | null;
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
    const reset = interval ? detectQuotaReset(identity, interval.end, sample) : null;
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
        nextReset: false,
        previousReset: reset,
      };
      intervals.push(interval);
      continue;
    }
    if (identity.source === "codex" && used === 100 && interval.exhaustedAt === null) {
      // The transition starts at the previous valid reading; everything after
      // the first 100% reading is extra credit.
      interval.exhaustedAt = Date.parse(sample.sampled_at);
      interval.preExhaustionAt = Date.parse(interval.end.sampled_at);
    }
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

function intervalValue(
  interval: Interval,
  buckets: Array<Usage>,
  value: ValueBucket,
  inProgress: boolean,
): WeeklyQuotaInterval {
  const coverage = new Map<string, Coverage>();
  const missing = new Set<string>();
  let usd: number | null = null;
  let hasExcludedUsage = false;
  let hasUncertainExhaustionUsage = false;
  const valueByModel = new Map<string, number>();
  const exhausted = interval.exhaustedAt !== null;
  // A cycle that reached 100% consumed exactly 100 - startUsed of subscription
  // quota, even if a later reading is anomalous.
  const used = exhausted
    ? Math.max(0, 100 - interval.startUsed)
    : Math.max(0, interval.endUsed - interval.startUsed);
  const start = Date.parse(interval.start.sampled_at);
  const end = Date.parse(interval.end.sampled_at);
  const startHour = Math.floor(start / HOUR_MS) * HOUR_MS;
  const sameHour = startHour === Math.floor(end / HOUR_MS) * HOUR_MS;
  const min = sameHour ? startHour : start;
  const prior = interval.previousReset ? Date.parse(interval.previousReset.window_start) : null;
  if (start < end && (!sameHour || used > 0)) {
    for (const bucket of buckets) {
      const hour = Date.parse(bucket.bucket_start);
      const hourEnd = hour + HOUR_MS;
      if (
        hour < min ||
        (interval.nextReset && hourEnd > end) ||
        (prior !== null && hour < start && hourEnd > prior)
      ) {
        continue;
      }
      if (exhausted && (interval.preExhaustionAt === null || hourEnd > interval.preExhaustionAt)) {
        // Hours after the first 100% reading are extra credit. Hours between
        // the last sub-100 reading and that reading contain an unknown
        // subscription/extra-credit mix. Neither contributes to the measured
        // amount, pricing coverage or model mix.
        if (
          interval.preExhaustionAt !== null &&
          interval.exhaustedAt !== null &&
          hour < interval.exhaustedAt &&
          !value(bucket).excluded
        ) {
          hasUncertainExhaustionUsage = true;
        }
        continue;
      }
      const price = value(bucket);
      if (price.excluded) {
        hasExcludedUsage = true;
        continue;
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
  } else if (exhausted && coverage.size === 0 && !hasExcludedUsage) {
    // Exhaustion left no definitely pre-exhaustion usage to measure.
    status = "insufficient_sample";
  } else if (ratio === null || ratio < 0.8) {
    status = "incomplete_pricing";
  } else if (ratio < 1 || hasUncertainExhaustionUsage) {
    // The uncertain transition makes a fully priced prefix a lower bound.
    status = "partial";
  } else {
    status = "ok";
  }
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
      usd !== null && (status === "ok" || status === "partial") ? usd / (used / 100) : null,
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
  const [usage, labels, value] = await Promise.all([
    weeklyUsage(database, source, start, now),
    dashboardAccountLabels(database, source),
    loadRateBook(database),
  ]);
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
          value,
          !interval.nextReset && resetsAt !== null && Date.parse(resetsAt) > now.getTime(),
        );
      }),
    };
  });
  return { generated_at: now.toISOString(), series: publicQuotaSeries(series, labels) };
}
