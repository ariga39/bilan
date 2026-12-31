import { DEFAULT_QUOTA_RESET_LIMIT, effectiveRemaining, effectiveUsed } from "@bilan/shared";
import type {
  QuotaReset,
  QuotaResetsInput,
  QuotaResetsResponse,
  QuotaSeriesIdentity,
} from "@bilan/shared";
import { quotaObservations as observations, quotaWindows as windows } from "@bilan/shared/db";
import type { BilanDb } from "@bilan/shared/db";
import { and, asc, desc, eq, inArray, isNotNull, not, or, sql } from "drizzle-orm";
import type { SQLWrapper } from "drizzle-orm";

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
  windowKind,
  windowMatches,
} from "./observations";
import type { QuotaSample } from "./observations";

const rowId = sql<number>`${observations}.rowid`;

function compareResets(left: QuotaReset, right: QuotaReset): number {
  return (
    Date.parse(right.detected_at) - Date.parse(left.detected_at) ||
    left.source.localeCompare(right.source) ||
    left.account.localeCompare(right.account) ||
    left.bucket_id.localeCompare(right.bucket_id) ||
    left.slot.localeCompare(right.slot)
  );
}

/** The original lightweight event query, used for unaffected sources and scoped windows. */
async function scopedQuotaResets(
  database: BilanDb,
  input: QuotaResetsInput,
  now: Date,
  window: NonNullable<QuotaResetsInput["window"]>,
  limit: number,
  excludeWeeklyReports: boolean,
): Promise<Array<QuotaReset>> {
  const start = new Date(now.getTime() - Number.parseInt(input.range, 10) * DAY_MS);
  const used = sql<
    number | null
  >`coalesce(${windows.usedPercent}, 100 - ${windows.remainingPercent})`;
  const valid = database.$with("valid_quota_samples").as(
    database
      .select({
        ...observationIdentity,
        ...sampleFields,
        source: observationIdentity.source.as("source"),
        resets_at: sampleFields.resets_at.as("resets_at"),
        time: sampledEpoch.as("sample_time"),
        used: used.as("effective_used"),
        remaining: sql<
          number | null
        >`coalesce(${windows.remainingPercent}, 100 - ${windows.usedPercent})`.as(
          "effective_remaining",
        ),
        kind: windowKind.as("window_kind"),
        rank: sql<number>`row_number() OVER (
        PARTITION BY ${observations.source}, ${observations.account}, ${windows.bucketId}, ${windows.slot}, ${sampledEpoch}
        ORDER BY ${ingestedEpoch} DESC, ${observations}.rowid DESC
      )`.as("sample_rank"),
      })
      .from(observations)
      .innerJoin(windows, observationWindowJoin)
      .where(
        and(
          validObservations(start, now, input.source),
          excludeWeeklyReports ? not(inArray(observations.source, ["agy", "codex"])) : undefined,
          windowMatches(window),
        ),
      ),
  );
  function lag<T>(value: SQLWrapper, alias: string) {
    return sql<T>`lag(${value}) OVER (
      PARTITION BY ${valid.source}, ${valid.account}, ${valid.bucket_id}, ${valid.slot} ORDER BY ${valid.time}
    )`.as(alias);
  }
  const previous = database.$with("quota_transitions").as(
    database
      .select({
        source: valid.source,
        account: valid.account,
        bucket_id: valid.bucket_id,
        slot: valid.slot,
        sampled_at: valid.sampled_at,
        resets_at: valid.resets_at,
        used_percent: valid.used_percent,
        remaining_percent: valid.remaining_percent,
        time: valid.time,
        used: valid.used,
        kind: valid.kind,
        beforeTime: lag<number | null>(valid.time, "before_time"),
        beforeSample: lag<string | null>(valid.sampled_at, "before_sample"),
        beforeRemaining: lag<number | null>(valid.remaining, "before_remaining"),
        beforeUsed: lag<number | null>(valid.used, "before_used"),
        beforeReset: lag<string | null>(valid.resets_at, "before_reset"),
      })
      .from(valid)
      .where(and(eq(valid.rank, 1), isNotNull(valid.used))),
  );
  const resetTime = sql`unixepoch(${previous.beforeReset}, 'subsec')`;
  const crossesSchedule = sql<boolean>`coalesce(
    ${previous.beforeTime} < ${resetTime} AND ${resetTime} <= ${previous.time}, 0)`;
  const midCycle = and(
    not(crossesSchedule),
    sql<boolean>`${previous.used} <= ${previous.beforeUsed} - 5`,
  );
  const events = input.midCycleOnly ? midCycle : or(midCycle, crossesSchedule);

  const rows = await database
    .with(valid, previous)
    .select({
      source: previous.source,
      account: previous.account,
      bucket_id: previous.bucket_id,
      slot: previous.slot,
      sampled_at: previous.sampled_at,
      resets_at: previous.resets_at,
      used_percent: previous.used_percent,
      remaining_percent: previous.remaining_percent,
      beforeSample: previous.beforeSample,
      beforeReset: previous.beforeReset,
      beforeRemaining: previous.beforeRemaining,
      afterUsed: previous.used,
      scheduled: crossesSchedule.mapWith(Boolean),
    })
    .from(previous)
    .where(events)
    .orderBy(
      desc(previous.time),
      asc(previous.source),
      asc(previous.account),
      asc(previous.bucket_id),
      asc(previous.slot),
    )
    .limit(limit);
  return rows.flatMap((row): Array<QuotaReset> =>
    row.beforeSample === null
      ? []
      : [
          {
            source: row.source,
            account: row.account,
            bucket_id: row.bucket_id,
            slot: row.slot,
            kind: row.scheduled ? "scheduled_reset" : "mid_cycle_reset",
            reset_scope: row.scheduled ? null : (row.afterUsed ?? 100) <= 5 ? "full" : "partial",
            window_start: row.beforeSample,
            detected_at: row.sampled_at,
            before_remaining_percent: row.beforeRemaining,
            after_remaining_percent: effectiveRemaining(row),
            before_resets_at: row.beforeReset,
            after_resets_at: row.resets_at,
          },
        ],
  );
}

export function weeklyResetSamples(database: BilanDb, input: QuotaResetsInput, now: Date) {
  const start = new Date(now.getTime() - Number.parseInt(input.range, 10) * DAY_MS);
  return database
    .select({
      ...observationIdentity,
      ...sampleFields,
      row_id: rowId,
      ingested_epoch: ingestedEpoch,
    })
    .from(observations)
    .innerJoin(windows, observationWindowJoin)
    .where(
      and(
        validObservations(start, now, input.source),
        input.source ? undefined : inArray(observations.source, ["agy", "codex"]),
        windowMatches("7d"),
      ),
    )
    .orderBy(
      asc(sampledEpoch),
      desc(ingestedEpoch),
      desc(rowId),
      asc(windows.bucketId),
      asc(windows.slot),
    );
}

async function weeklyResetsWithEvidence(
  database: BilanDb,
  input: QuotaResetsInput,
  now: Date,
  limit: number,
): Promise<Array<QuotaReset>> {
  const rows = await weeklyResetSamples(database, input, now);
  const groups = new Map<string, { identity: QuotaSeriesIdentity; samples: Array<QuotaSample> }>();
  for (const { source, account, bucket_id, slot, ...sample } of rows) {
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
  const resets: Array<QuotaReset> = [];
  for (const { identity, samples } of groups.values()) {
    let previousValid: QuotaSample | null = null;
    let previousUsed: number | null = null;
    let pending: QuotaReset | null = null;
    for (const sample of filterStaleSnapshotReplays(identity.source, samples)) {
      const used = effectiveUsed(sample);
      if (used === null) {
        continue;
      }
      if (previousValid !== null) {
        const reset = detectQuotaReset(identity, "7d", previousValid, sample);
        if (reset !== null) {
          pending = reset.kind === "mid_cycle_reset" && reset.reset_scope === "full" ? reset : null;
          if (pending) {
            pending.first_consumption = null;
          }
          resets.push(reset);
        } else if (pending && previousUsed !== null && used > previousUsed) {
          pending.first_consumption = {
            sampled_at: sample.sampled_at,
            resets_at: sample.resets_at,
          };
          pending = null;
        }
      }
      previousValid = sample;
      previousUsed = used;
    }
  }
  return resets
    .filter((reset) => !input.midCycleOnly || reset.kind === "mid_cycle_reset")
    .sort(compareResets)
    .slice(0, limit);
}

export async function getQuotaResets(
  database: BilanDb,
  input: QuotaResetsInput,
  now = new Date(),
): Promise<QuotaResetsResponse> {
  const window = input.window ?? "7d";
  const limit = input.limit ?? DEFAULT_QUOTA_RESET_LIMIT;
  const corrected =
    window === "7d" &&
    (input.source === undefined || input.source === "agy" || input.source === "codex");
  const [scoped, correctedResets, labels] = await Promise.all([
    corrected && input.source !== undefined
      ? Promise.resolve([])
      : scopedQuotaResets(database, input, now, window, limit, corrected),
    corrected ? weeklyResetsWithEvidence(database, input, now, limit) : Promise.resolve([]),
    dashboardAccountLabels(database, input.source),
  ]);
  const resets = [...scoped, ...correctedResets]
    .filter((reset) => !input.midCycleOnly || reset.kind === "mid_cycle_reset")
    .sort(compareResets)
    .slice(0, limit);
  return { generated_at: now.toISOString(), resets: publicQuotaSeries(resets, labels) };
}
