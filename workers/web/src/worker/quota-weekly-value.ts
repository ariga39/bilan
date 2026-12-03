import { effectiveUsed, HOUR_MS } from "@bilan/shared";
import type {
  QuotaSeriesIdentity,
  WeeklyQuotaInput,
  WeeklyQuotaCycle,
  WeeklyQuotaResponse,
} from "@bilan/shared";
import {
  createDb,
  quotaObservations as observations,
  quotaWindows as windows,
} from "@bilan/shared/db";
import { agyQuotaPool } from "@bilan/shared/valuation";
import type { D1Database } from "@cloudflare/workers-types";
import { and, asc, desc, isNotNull, notInArray, or, sql } from "drizzle-orm";

import { dashboardAccountLabels, publicQuotaSeries } from "./dashboard-accounts";
import {
  DAY_MS,
  detectQuotaReset,
  ingestedEpoch,
  observationIdentity,
  observationWindowJoin,
  quotaSeriesKey,
  sampledEpoch,
  sampleFields,
  validObservations,
  weeklyWindow,
} from "./quota-observations";
import type { QuotaSample } from "./quota-observations";
import { weeklyUsage } from "./quota-weekly-usage";
import { loadRateBook } from "./rates";
import type { ValueBucket } from "./rates";

type Usage = Awaited<ReturnType<typeof weeklyUsage>>[number];

interface Segment {
  start: string;
  end: string;
  startUsed: number;
  endUsed: number;
  endsAtResetGap: boolean;
  previousResetSample: string | null;
}

interface Cycle {
  startedAt: string;
  endedAt: string;
  segments: Array<Segment>;
  resetsAt: string | null;
  midCycleResets: number;
}

function splitCycles(identity: QuotaSeriesIdentity, samples: Array<QuotaSample>): Array<Cycle> {
  const cycles: Array<Cycle> = [];
  let previous: (typeof samples)[number] | undefined;
  let cycle: Cycle | undefined;
  let segment: Segment | undefined;
  for (const sample of samples) {
    const used = effectiveUsed(sample);
    if (used === null) {
      continue;
    }
    const event = previous ? detectQuotaReset(identity, previous, sample) : null;
    if (event && segment) {
      segment.endsAtResetGap = true;
    }
    if (!cycle || event?.kind === "scheduled_reset") {
      cycle = {
        startedAt: sample.sampled_at,
        endedAt: sample.sampled_at,
        segments: [],
        resetsAt: null,
        midCycleResets: 0,
      };
      cycles.push(cycle);
    }
    if (!segment || event) {
      segment = {
        start: sample.sampled_at,
        end: sample.sampled_at,
        startUsed: used,
        endUsed: used,
        endsAtResetGap: false,
        previousResetSample: event?.window_start ?? null,
      };
      cycle.segments.push(segment);
    }
    if (event?.kind === "mid_cycle_reset") {
      cycle.midCycleResets += 1;
    }
    segment.end = sample.sampled_at;
    segment.endUsed = used;
    cycle.endedAt = sample.sampled_at;
    cycle.resetsAt = sample.resets_at;
    previous = sample;
  }
  return cycles;
}

interface Coverage {
  units: number;
  pricedUnits: number;
  models: Map<string, number>;
}

function cycleValue(
  cycle: Cycle,
  buckets: Array<Usage>,
  value: ValueBucket,
  inProgress: boolean,
): WeeklyQuotaCycle {
  const coverage = new Map<string, Coverage>();
  const missing = new Set<string>();
  let usd: number | null = null;
  let used = 0;
  let cursor = 0;
  const valueByModel = new Map<string, number>();
  for (const segment of cycle.segments) {
    const start = Date.parse(segment.start);
    const end = Date.parse(segment.end);
    const consumption = Math.max(0, segment.endUsed - segment.startUsed);
    used += consumption;
    if (start >= end) {
      continue;
    }
    const startHour = Math.floor(start / HOUR_MS) * HOUR_MS;
    const sameHour = startHour === Math.floor(end / HOUR_MS) * HOUR_MS;
    if (sameHour && consumption === 0) {
      continue;
    }
    const min = sameHour ? startHour : start;
    const prior =
      segment.previousResetSample === null ? null : Date.parse(segment.previousResetSample);
    for (let bucket = buckets[cursor]; bucket; bucket = buckets[cursor]) {
      const hour = Date.parse(bucket.bucket_start);
      if (hour >= end) {
        break;
      }
      // Moving the cursor only forward counts each hour's records once per cycle.
      cursor += 1;
      if (
        hour < min ||
        (segment.endsAtResetGap && hour + HOUR_MS > end) ||
        (prior !== null && hour < start && hour + HOUR_MS > prior)
      ) {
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
      const price = value(bucket);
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
  let status: WeeklyQuotaCycle["status"];
  if (used < 10) {
    status = "insufficient_sample";
  } else if (ratio === null || ratio < 0.8) {
    status = "incomplete_pricing";
  } else if (ratio < 1) {
    status = "partial";
  } else {
    status = "ok";
  }
  return {
    started_at: cycle.startedAt,
    ended_at: cycle.endedAt,
    latest_resets_at: cycle.resetsAt,
    in_progress: inProgress,
    used_percent: used,
    segment_count: cycle.segments.length,
    mid_cycle_resets: cycle.midCycleResets,
    observed_usd: usd,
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
  return `${source}\u0000${account}\u0000${source === "agy" ? (pool ?? "") : ""}`;
}

export async function getWeeklyQuotaValue(
  db: D1Database,
  { source, weeks }: WeeklyQuotaInput,
  now = new Date(),
): Promise<WeeklyQuotaResponse> {
  const start = new Date(now.getTime() - weeks * 7 * DAY_MS);
  const database = createDb(db);
  const samples = await database
    .select({ ...observationIdentity, ...sampleFields })
    .from(observations)
    .innerJoin(windows, observationWindowJoin)
    .where(
      and(
        validObservations(start, now, source),
        weeklyWindow,
        notInArray(observations.account, ["default", "unattributed"]),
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
    cycles: splitCycles(identity, samples).slice(-weeks),
  }));
  if (!eligible.length) {
    return { generated_at: now.toISOString(), series: [] };
  }
  const [usage, labels, value] = await Promise.all([
    weeklyUsage(database, source, start, now),
    dashboardAccountLabels(db, source),
    loadRateBook(db),
  ]);
  const byPool = new Map<string, Array<Usage>>();
  for (const bucket of usage) {
    const key = poolKey(bucket.source, bucket.account, agyQuotaPool(bucket.model));
    const pool = byPool.get(key);
    if (pool) {
      pool.push(bucket);
    } else {
      byPool.set(key, [bucket]);
    }
  }
  const series = eligible.map(({ identity, cycles }) => {
    const buckets =
      byPool.get(poolKey(identity.source, identity.account, identity.bucket_id)) ?? [];
    return {
      ...identity,
      cycles: cycles.map((cycle, index) =>
        cycleValue(
          cycle,
          buckets,
          value,
          index === cycles.length - 1 &&
            cycle.resetsAt !== null &&
            Date.parse(cycle.resetsAt) > now.getTime(),
        ),
      ),
    };
  });
  return { generated_at: now.toISOString(), series: publicQuotaSeries(series, labels) };
}
