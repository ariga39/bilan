import { effectiveUsed, isWeeklyWindow } from "@bilan/shared";
import type { QuotaSeriesIdentity, WeeklyQuotaCycle, WeeklyQuotaResponse } from "@bilan/shared";
import { agyQuotaPool } from "@bilan/shared/valuation";
import type { D1Database } from "@cloudflare/workers-types";

import { dashboardAccountLabels, publicQuotaSeries } from "./dashboard-accounts";
import { DAY_MS, detectQuotaReset, readObservedSeries } from "./quota-history";
import { loadRateBook } from "./rates";
import type { ValueBucket } from "./rates";

const HOUR_MS = 3_600_000;

type Usage = Parameters<ValueBucket>[0] & {
  account: string;
  unit_kind: string;
  accounting_basis: string;
};

interface Segment {
  start: string;
  end: string;
  startUsed: number;
  endUsed: number;
  endsAtResetGap: boolean;
}

interface Cycle {
  startedAt: string;
  endedAt: string;
  segments: Array<Segment>;
  resetsAt: string | null;
  midCycleResets: number;
}

type ObservedSeries = Awaited<ReturnType<typeof readObservedSeries>>[number];

function splitCycles(
  identity: QuotaSeriesIdentity,
  samples: ObservedSeries["samples"],
): Array<Cycle> {
  const cycles: Array<Cycle> = [];
  let previous: (typeof samples)[number] | undefined;
  let cycle: Cycle | undefined;
  let segment: Segment | undefined;
  for (const sample of samples) {
    if (!isWeeklyWindow({ ...sample, slot: identity.slot })) {
      continue;
    }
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
  for (const segment of cycle.segments) {
    const start = Date.parse(segment.start);
    const end = Date.parse(segment.end);
    used += Math.max(0, segment.endUsed - segment.startUsed);
    for (let bucket = buckets[cursor]; bucket; bucket = buckets[cursor]) {
      const hour = Date.parse(bucket.bucket_start);
      if (hour >= end) {
        break;
      }
      cursor += 1;
      if (hour < start || (segment.endsAtResetGap && hour + HOUR_MS > end)) {
        continue;
      }
      const key = JSON.stringify([bucket.accounting_basis, bucket.unit_kind]);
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
      }
    }
  }

  // Calculate proportions within compatible units, then average the proportions.
  let pricedRatio = 0;
  const models = new Map<string, number>();
  for (const group of coverage.values()) {
    pricedRatio += group.pricedUnits / group.units;
    for (const [model, units] of group.models) {
      models.set(model, (models.get(model) ?? 0) + units / group.units / coverage.size);
    }
  }
  const ratio = coverage.size ? pricedRatio / coverage.size : null;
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
  return JSON.stringify([source, account, source === "agy" ? pool : null]);
}

export async function getWeeklyQuotaValue(
  db: D1Database,
  weeks: number,
  now = new Date(),
): Promise<WeeklyQuotaResponse> {
  const start = new Date(now.getTime() - weeks * 7 * DAY_MS);
  const observed = await readObservedSeries(db, start, now, ["agy", "codex"], "weekly");
  const eligible = observed.flatMap(({ identity, samples }) => {
    if (identity.account === "default" || identity.account === "unattributed") {
      return [];
    }
    const cycles = splitCycles(identity, samples).slice(-weeks);
    return cycles.length ? [{ identity, cycles }] : [];
  });
  if (!eligible.length) {
    return { generated_at: now.toISOString(), series: [] };
  }
  const [usage, labels, value] = await Promise.all([
    db
      .prepare(`
      SELECT source, account, model, bucket_start, accounting_basis, unit_kind, unit_count,
             input_tokens, input_counted, cached_tokens, cached_counted, cache_write_tokens,
             cache_write_counted, output_tokens, output_counted
      FROM usage_buckets
      WHERE source IN ('codex', 'agy') AND account NOT IN ('default', 'unattributed')
        AND bucket_start >= ? AND bucket_start < ? AND unit_count > 0
      ORDER BY bucket_start
    `)
      .bind(start.toISOString(), now.toISOString())
      .all<Usage>(),
    dashboardAccountLabels(db),
    loadRateBook(db),
  ]);
  const byPool = new Map<string, Array<Usage>>();
  for (const bucket of usage.results) {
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
