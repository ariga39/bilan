import { anonymizeUsageAccounts, effectiveUsed, QUOTA_HISTORY_WINDOWS } from "@bilan/shared";
import type {
  QuotaHistoryInput,
  QuotaHistoryPoint,
  QuotaHistoryResponse,
  QuotaHistorySeries,
  QuotaRange,
  QuotaReset,
  QuotaSeriesIdentity,
} from "@bilan/shared";
import { quotaObservations as observations, quotaWindows as windows } from "@bilan/shared/db";
import type { BilanDb } from "@bilan/shared/db";
import { and, asc, desc, eq, gt, inArray, lte, sql } from "drizzle-orm";

import { subscriptionPlugin } from "../../plugins";
import { dashboardAccountLabels, publicQuotaSeries } from "../dashboard-accounts";
import {
  DAY_MS,
  detectQuotaReset,
  ingestedEpoch,
  observationIdentity,
  observationWindowJoin,
  quotaSeriesKey,
  sampledBetween,
  sampledEpoch,
  sampleFields,
  StaleReplayFilter,
  trustworthyClock,
  validObservations,
  windowKind,
  windowMatches,
} from "./observations";
import type { QuotaSample } from "./observations";

const PAGE_SIZE = 8000;
const BUCKET_MS: Record<QuotaRange, number> = { "7d": 3_600_000, "30d": 14_400_000, "90d": DAY_MS };
const rowId = sql<number>`${observations}.rowid`;

interface Cursor {
  sampled_at: string;
  row_id: number;
  ingested_epoch: number;
  bucket_id: string;
  slot: string;
}

function activeAccounts(database: BilanDb, source: string, maxAgeMs: number, now: Date) {
  // Match Overview: successful, empty, and failed trustworthy attempts count.
  return database
    .selectDistinct({ account: observations.account })
    .from(observations)
    .where(
      and(
        eq(observations.source, source),
        trustworthyClock,
        sampledBetween(new Date(now.getTime() - maxAgeMs), new Date(now.getTime() + 300_000)),
        gt(sampledEpoch, (now.getTime() - maxAgeMs) / 1000),
        lte(sampledEpoch, (now.getTime() + 300_000) / 1000),
      ),
    );
}

function historyScope(
  database: BilanDb,
  input: QuotaHistoryInput,
  now: Date,
  active: Array<string> | undefined,
) {
  const start = new Date(now.getTime() - Number.parseInt(input.range, 10) * DAY_MS);
  return and(
    validObservations(start, now, input.source),
    active === undefined
      ? undefined
      : inArray(
          observations.account,
          database
            .select({ account: sql<string>`value` })
            .from(sql`json_each(${JSON.stringify(active)})`),
        ),
  );
}

export function quotaHistoryPage(
  database: BilanDb,
  input: QuotaHistoryInput,
  now: Date,
  active?: Array<string>,
  cursor?: Cursor,
) {
  return database
    .select({
      ...observationIdentity,
      ...sampleFields,
      row_id: rowId,
      ingested_epoch: ingestedEpoch,
      duration: windows.windowDurationMins,
    })
    .from(observations)
    .innerJoin(windows, observationWindowJoin)
    .where(
      and(
        historyScope(database, input, now, active),
        windowMatches(input.window),
        cursor
          ? sql<boolean>`(${observations.sampledAt}, -${ingestedEpoch}, -${rowId}, ${windows.bucketId}, ${windows.slot}) >
      (${cursor.sampled_at}, ${-cursor.ingested_epoch}, ${-cursor.row_id}, ${cursor.bucket_id}, ${cursor.slot})`
          : undefined,
        // Expose the cursor's time bound to the index independently of the tuple.
        cursor ? sql<boolean>`${observations.sampledAt} >= ${cursor.sampled_at}` : undefined,
      ),
    )
    .orderBy(
      asc(observations.sampledAt),
      desc(ingestedEpoch),
      desc(rowId),
      asc(windows.bucketId),
      asc(windows.slot),
    )
    .limit(PAGE_SIZE);
}

interface Run {
  identity: QuotaSeriesIdentity;
  series: QuotaHistorySeries;
  pending: QuotaHistoryPoint;
  previousValid: QuotaHistoryPoint | null;
  lastSeenTime: number;
  replay: StaleReplayFilter | undefined;
}

function retain(run: Run, point: QuotaHistoryPoint) {
  if (run.series.points.at(-1) !== point) {
    run.series.points.push(point);
  }
}

export async function getQuotaHistory(
  database: BilanDb,
  input: QuotaHistoryInput,
  now = new Date(),
): Promise<QuotaHistoryResponse> {
  const visibility = subscriptionPlugin(input.source)?.quota.visibility;
  const active =
    visibility?.kind === "active-window"
      ? (await activeAccounts(database, input.source, visibility.maxAgeMs, now)).map(
          (row) => row.account,
        )
      : undefined;
  if (active?.length === 0) {
    return { generated_at: now.toISOString(), series: [], resets: [], available_windows: [] };
  }
  const labelsQuery = dashboardAccountLabels(database, input.source);
  const metadataQuery = database
    .selectDistinct({ account: observations.account, window: windowKind })
    .from(observations)
    .innerJoin(windows, observationWindowJoin)
    .where(and(historyScope(database, input, now, active), sql<boolean>`${windowKind} IS NOT NULL`))
    .all();
  const runs = new Map<string, Run>();
  const resets: Array<QuotaReset> = [];
  const consume = (run: Run, sample: QuotaSample) => {
    const time = Date.parse(sample.sampled_at);
    const valid = effectiveUsed(sample) !== null;
    const reset = run.previousValid
      ? detectQuotaReset(run.identity, input.window, run.previousValid, sample)
      : null;
    const boundary = reset !== null || valid !== (effectiveUsed(run.pending) !== null);
    const point = { ...sample, reset_before: reset !== null };
    const lastTime = Date.parse(run.pending.sampled_at);
    if (
      boundary ||
      Math.floor(lastTime / BUCKET_MS[input.range]) !== Math.floor(time / BUCKET_MS[input.range])
    ) {
      retain(run, run.pending);
    }
    if (boundary) {
      retain(run, point);
    }
    if (reset) {
      resets.push(reset);
    }
    run.pending = point;
    if (valid) {
      run.previousValid = point;
    }
  };
  let cursor: Cursor | undefined;
  for (;;) {
    const rows = await quotaHistoryPage(database, input, now, active, cursor);
    for (const {
      source,
      account,
      bucket_id,
      slot,
      row_id: _id,
      ingested_epoch: _ingested,
      duration,
      ...sample
    } of rows) {
      const identity = { source, account, bucket_id, slot };
      const key = quotaSeriesKey(identity);
      const time = Date.parse(sample.sampled_at);
      const run = runs.get(key);
      const replay =
        run?.replay ??
        (input.window === "7d" && source === "agy" ? new StaleReplayFilter() : undefined);
      if (!run) {
        const accepted = replay ? replay.push(sample) : [sample];
        const first = accepted[0];
        if (!first) {
          continue;
        }
        const point = { ...first, reset_before: false };
        runs.set(key, {
          identity,
          series: { ...identity, window_duration_mins: duration, points: [point] },
          pending: point,
          previousValid: effectiveUsed(first) !== null ? point : null,
          lastSeenTime: time,
          replay,
        });
        continue;
      }
      if (run.lastSeenTime === time) {
        continue;
      }
      run.lastSeenTime = time;
      run.series.window_duration_mins = duration;
      const accepted = run.replay ? run.replay.push(sample) : [sample];
      for (const acceptedSample of accepted) {
        consume(run, acceptedSample);
      }
    }
    if (rows.length < PAGE_SIZE) {
      break;
    }
    cursor = rows.at(-1);
  }
  const series = Array.from(runs.values(), (run) => {
    if (run.replay) {
      for (const sample of run.replay.flush()) {
        consume(run, sample);
      }
    }
    retain(run, run.pending);
    return run.series;
  });
  const [metadata, labels] = await Promise.all([metadataQuery, labelsQuery]);
  const available = new Map<string, Set<string>>();
  for (const { account, window } of metadata) {
    if (window !== null) {
      const kinds = available.get(account) ?? new Set<string>();
      kinds.add(window);
      available.set(account, kinds);
    }
  }
  resets.sort((a, b) => Date.parse(b.detected_at) - Date.parse(a.detected_at));
  return {
    generated_at: now.toISOString(),
    series: publicQuotaSeries(series, labels),
    resets: publicQuotaSeries(resets, labels),
    available_windows: anonymizeUsageAccounts(
      Array.from(available, ([account, kinds]) => ({
        source: input.source,
        account,
        windows: QUOTA_HISTORY_WINDOWS.filter((kind) => kinds.has(kind)),
      })),
      labels,
      subscriptionPlugin,
    ),
  };
}
