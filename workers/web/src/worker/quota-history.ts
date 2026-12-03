import { effectiveRemaining, effectiveUsed } from "@bilan/shared";
import type {
  QuotaHistoryPoint,
  QuotaHistoryResponse,
  QuotaRange,
  QuotaReset,
  QuotaSeriesIdentity,
  QuotaSource,
} from "@bilan/shared";
import type { D1Database } from "@cloudflare/workers-types";

import { dashboardAccountLabels, publicQuotaSeries } from "./dashboard-accounts";

export const DAY_MS = 86_400_000;

type Sample = Omit<QuotaHistoryPoint, "reset_before"> & { window_duration_mins: number | null };
type WindowRow = QuotaSeriesIdentity & Sample;

interface ObservedSeries {
  identity: QuotaSeriesIdentity;
  samples: Array<Sample>;
}

// Keep both endpoints of each equal run, and both neighbors of a scheduled
// crossing even when the provider keeps reporting the old reset and percentages.
const COMPRESS_HISTORY = `
  , distinct_samples AS (
    SELECT *,
      ROW_NUMBER() OVER (
        PARTITION BY source, account, bucket_id, slot, sampled
        ORDER BY ingested DESC, insertion_order DESC
      ) AS rank
    FROM valid
  ), effective AS (
    SELECT *, COALESCE(remaining_percent, 100 - used_percent) AS remaining,
      COALESCE(used_percent, 100 - remaining_percent) AS used
    FROM distinct_samples
    WHERE rank = 1
  ), neighbors AS (
    SELECT *,
      LAG(sampled) OVER series AS prev_sampled, LEAD(sampled) OVER series AS next_sampled,
      LAG(remaining) OVER series AS prev_remaining, LEAD(remaining) OVER series AS next_remaining,
      LAG(used) OVER series AS prev_used, LEAD(used) OVER series AS next_used,
      LAG(resets_at) OVER series AS prev_reset, LEAD(resets_at) OVER series AS next_reset
    FROM effective
    WINDOW series AS (PARTITION BY source, account, bucket_id, slot ORDER BY sampled)
  )
  SELECT source, account, bucket_id, slot, sampled_at,
         used_percent, remaining_percent, resets_at, status, window_duration_mins
  FROM neighbors
  WHERE prev_sampled IS NULL OR next_sampled IS NULL
    OR remaining IS NOT prev_remaining OR remaining IS NOT next_remaining
    OR used IS NOT prev_used OR used IS NOT next_used
    OR resets_at IS NOT prev_reset OR resets_at IS NOT next_reset
    OR (prev_sampled < julianday(prev_reset) AND julianday(prev_reset) <= sampled)
    OR (sampled < julianday(resets_at) AND julianday(resets_at) <= next_sampled)
  ORDER BY sampled
`;

export async function readObservedSeries(
  db: D1Database,
  start: Date,
  now: Date,
  sources: ReadonlyArray<QuotaSource>,
  mode: "history" | "weekly",
): Promise<Array<ObservedSeries>> {
  const { results } = await db
    .prepare(`
    WITH valid AS (
      SELECT o.source, o.account, w.bucket_id, w.slot, o.sampled_at,
             w.used_percent, w.remaining_percent,
             CASE WHEN julianday(w.resets_at) > julianday('1970-01-01') THEN w.resets_at END AS resets_at,
             w.status, w.window_duration_mins, julianday(o.sampled_at) AS sampled,
             julianday(o.ingested_at) AS ingested, o.rowid AS insertion_order
      FROM quota_observations o JOIN quota_windows w USING (producer_id, sample_id)
      WHERE o.source IN (${sources.map(() => "?").join(", ")})
        AND o.status = 'ok' AND o.time_anomaly IS NULL
        AND julianday(o.sampled_at) <= julianday(o.ingested_at) + 5.0 / 1440
        AND julianday(o.sampled_at) BETWEEN julianday(?) AND julianday(?)
    )
    ${
      mode === "history"
        ? COMPRESS_HISTORY
        : `
      SELECT source, account, bucket_id, slot, sampled_at,
             used_percent, remaining_percent, resets_at, status, window_duration_mins
      FROM valid
      ORDER BY sampled, ingested DESC, insertion_order DESC
    `
    }
  `)
    .bind(...sources, start.toISOString(), now.toISOString())
    .all<WindowRow>();
  const grouped = new Map<string, ObservedSeries>();
  for (const { source, account, bucket_id, slot, ...sample } of results) {
    const key = JSON.stringify([source, account, bucket_id, slot]);
    let group = grouped.get(key);
    if (!group) {
      group = { identity: { source, account, bucket_id, slot }, samples: [] };
      grouped.set(key, group);
    }
    const last = group.samples.at(-1);
    if (last && Date.parse(last.sampled_at) === Date.parse(sample.sampled_at)) {
      continue;
    }
    group.samples.push(sample);
  }
  return [...grouped.values()];
}

export function detectQuotaReset(
  identity: QuotaSeriesIdentity,
  prev: Sample,
  curr: Sample,
): QuotaReset | null {
  const before = effectiveUsed(prev);
  const after = effectiveUsed(curr);
  if (before === null || after === null) {
    return null;
  }
  const reset = prev.resets_at === null ? 0 : Date.parse(prev.resets_at);
  const scheduled = Date.parse(prev.sampled_at) < reset && reset <= Date.parse(curr.sampled_at);
  if (!scheduled && after > before - 5) {
    return null;
  }
  return {
    ...identity,
    kind: scheduled ? "scheduled_reset" : "mid_cycle_reset",
    reset_scope: scheduled ? null : after <= 5 ? "full" : "partial",
    window_start: prev.sampled_at,
    detected_at: curr.sampled_at,
    before_remaining_percent: effectiveRemaining(prev),
    after_remaining_percent: effectiveRemaining(curr),
    before_resets_at: prev.resets_at,
    after_resets_at: curr.resets_at,
  };
}

export async function getQuotaHistory(
  db: D1Database,
  range: QuotaRange,
  source?: QuotaSource,
  now = new Date(),
): Promise<QuotaHistoryResponse> {
  const start = new Date(now.getTime() - Number.parseInt(range, 10) * DAY_MS);
  const [observed, labels] = await Promise.all([
    readObservedSeries(db, start, now, source ? [source] : ["agy", "codex", "opencode"], "history"),
    dashboardAccountLabels(db),
  ]);
  const resets: Array<QuotaReset> = [];
  const series = observed.map(({ identity, samples }) => {
    const points: Array<QuotaHistoryPoint> = [];
    let previous: Sample | undefined;
    let plateauSize = 0;
    for (const current of samples) {
      const { window_duration_mins: _duration, ...sample } = current;
      const event = previous ? detectQuotaReset(identity, previous, current) : null;
      if (event) {
        resets.push(event);
      }
      if (effectiveUsed(sample) !== null) {
        previous = current;
      }
      const point = { ...sample, reset_before: event !== null };
      const last = points.at(-1);
      if (
        !event &&
        last &&
        effectiveRemaining(last) === effectiveRemaining(point) &&
        last.resets_at === point.resets_at
      ) {
        if (plateauSize >= 2) {
          points.pop();
        }
        plateauSize += 1;
      } else {
        plateauSize = 1;
      }
      points.push(point);
    }
    return {
      ...identity,
      window_duration_mins: samples.at(-1)?.window_duration_mins ?? null,
      points,
    };
  });
  resets.sort((left, right) => Date.parse(right.detected_at) - Date.parse(left.detected_at));
  return {
    generated_at: now.toISOString(),
    series: publicQuotaSeries(series, labels),
    resets: publicQuotaSeries(resets, labels),
  };
}
