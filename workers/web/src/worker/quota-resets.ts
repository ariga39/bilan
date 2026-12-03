import { DEFAULT_QUOTA_RESET_LIMIT, effectiveRemaining } from "@bilan/shared";
import type { QuotaReset, QuotaResetsInput, QuotaResetsResponse } from "@bilan/shared";
import {
  createDb,
  quotaObservations as observations,
  quotaWindows as windows,
} from "@bilan/shared/db";
import type { D1Database } from "@cloudflare/workers-types";
import { and, asc, desc, eq, isNotNull, not, or, sql } from "drizzle-orm";
import type { SQLWrapper } from "drizzle-orm";

import { dashboardAccountLabels, publicQuotaSeries } from "./dashboard-accounts";
import {
  DAY_MS,
  ingestedEpoch,
  observationIdentity,
  observationWindowJoin,
  sampledEpoch,
  sampleFields,
  validObservations,
  windowKind,
  windowMatches,
} from "./quota-observations";

export async function getQuotaResets(
  db: D1Database,
  input: QuotaResetsInput,
  now = new Date(),
): Promise<QuotaResetsResponse> {
  const database = createDb(db);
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
          input.window === undefined ? undefined : windowMatches(input.window),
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
  const events = input.midCycleOnly
    ? midCycle
    : or(
        midCycle,
        and(crossesSchedule, input.window === undefined ? eq(previous.kind, "7d") : undefined),
      );

  const [rows, labels] = await Promise.all([
    database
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
      .limit(input.limit ?? DEFAULT_QUOTA_RESET_LIMIT),
    dashboardAccountLabels(db, input.source),
  ]);
  const resets = rows.flatMap((row): Array<QuotaReset> =>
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
  return { generated_at: now.toISOString(), resets: publicQuotaSeries(resets, labels) };
}
