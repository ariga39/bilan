import {
  quotaObservations as observations,
  quotaWindows as windows,
  createDb,
} from "@bilan/shared/db";
import type { BilanDb } from "@bilan/shared/db";
import { ageSeconds, parseTimestamp } from "@bilan/shared";
import type {
  QuotaAnomaly,
  QuotaAttempt,
  QuotaObservation,
  QuotaObservationStatus,
  QuotaResponse,
  QuotaWindow,
  QuotaWindowStatus,
} from "@bilan/shared";
import { and, asc, desc, eq, lte, or, sql } from "drizzle-orm";
import { Hono } from "hono";

import { dashboardAccountLabels, projectQuotaOverview } from "../dashboard-accounts";
import { observationWindowJoin, sampledEpoch } from "./observations";
import type { Env } from "../types";

const PASSIVE_STALE_AFTER_SECONDS = 24 * 60 * 60;
const MAX_ANOMALIES_PER_SUBJECT = 5;
// Telemetre already flags samples that are more than five minutes ahead of
// their receive time. Apply the same allowance at the read boundary so a push
// without that upstream flag still cannot pin freshness to a future clock.
const CLOCK_SKEW_TOLERANCE_SECONDS = 5 * 60;

const FUTURE_CLOCK_ANOMALY = "future_clock_skew";

function anomalyExpression() {
  return sql<number>`CASE
    WHEN ${observations.timeAnomaly} IS NOT NULL
      OR julianday(${observations.sampledAt}) > julianday(${observations.ingestedAt}) + (${CLOCK_SKEW_TOLERANCE_SECONDS} / 86400.0)
    THEN 1 ELSE 0
  END`;
}

function resetSeconds(nowMs: number, timestamp: string | null): number | null {
  const parsed = parseTimestamp(timestamp);
  if (parsed === null) {
    return null;
  }
  return Math.max(0, Math.round((parsed - nowMs) / 1000));
}

function observationStatus(value: string): QuotaObservationStatus {
  if (value === "ok" || value === "empty") {
    return value;
  }
  return "error";
}

function windowStatus(value: string | null): QuotaWindowStatus | null {
  if (value === "ok" || value === "limited" || value === "cooldown" || value === "unknown") {
    return value;
  }
  return value === null ? null : "unknown";
}

function hasPassedReset(windows: ReadonlyArray<QuotaWindow>, nowMs: number): boolean {
  for (const window of windows) {
    const resetsAt = parseTimestamp(window.resets_at);
    if (resetsAt !== null && resetsAt > 0 && resetsAt <= nowMs) {
      return true;
    }
  }
  return false;
}

function isStale(
  age: number | null,
  intervalSeconds: number | null,
  windows: ReadonlyArray<QuotaWindow>,
  nowMs: number,
): boolean {
  if (age === null) {
    return true;
  }
  if (intervalSeconds !== null && intervalSeconds > 0) {
    return age > intervalSeconds * 2;
  }
  return age > PASSIVE_STALE_AFTER_SECONDS || hasPassedReset(windows, nowMs);
}

function subjectFor(
  subjects: Map<string, MutableSubject>,
  source: string,
  account: string,
): MutableSubject {
  const key = `${source}\u0000${account}`;
  let subject = subjects.get(key);
  if (!subject) {
    subject = {
      source,
      account,
      latest_valid: null,
      latest_attempt: null,
      anomalies: [],
    };
    subjects.set(key, subject);
  }
  return subject;
}

interface MutableSubject {
  source: string;
  account: string;
  latest_valid: QuotaObservation | null;
  latest_attempt: QuotaAttempt | null;
  anomalies: Array<QuotaAnomaly>;
}

type LatestValidRow = Awaited<ReturnType<typeof loadLatestValidRows>>[number];
type AttemptRow = Awaited<ReturnType<typeof loadAttemptRows>>[number];

function validObservation(row: LatestValidRow, nowMs: number): QuotaObservation {
  const age = ageSeconds(nowMs, row.sampled_at);
  return {
    sample_id: row.sample_id,
    observer_machine: row.observer_machine,
    sampled_at: row.sampled_at,
    interval_seconds: row.interval_seconds,
    sample_age_seconds: age,
    is_stale: false,
    status: observationStatus(row.status),
    time_anomaly: row.time_anomaly,
    error_summary: row.error_summary,
    windows: [],
  };
}

function windowView(row: LatestValidRow, nowMs: number): QuotaWindow | null {
  if (row.bucket_id === null || row.slot === null) {
    return null;
  }
  return {
    bucket_id: row.bucket_id,
    slot: row.slot,
    label: row.label,
    used_percent: row.used_percent,
    remaining_percent: row.remaining_percent,
    status: windowStatus(row.window_status),
    resets_at: row.resets_at,
    reset_in_seconds: resetSeconds(nowMs, row.resets_at),
    window_duration_mins: row.window_duration_mins,
  };
}

function attemptView(row: AttemptRow, nowMs: number): QuotaAttempt {
  return {
    sample_id: row.sample_id,
    observer_machine: row.observer_machine,
    sampled_at: row.sampled_at,
    sample_age_seconds: ageSeconds(nowMs, row.sampled_at),
    status: observationStatus(row.status),
    time_anomaly: row.time_anomaly ?? (row.is_anomaly === 1 ? FUTURE_CLOCK_ANOMALY : null),
    error_summary: row.error_summary,
  };
}

async function loadLatestValidRows(database: BilanDb) {
  // A cached callback can carry only expired windows alongside undated pools.
  // Compare against capture time so genuine historical observations stay valid.
  const lastDeadline = database
    .select({ deadline: sql<number>`max(unixepoch(${windows.resetsAt}, 'subsec'))` })
    .from(windows)
    .where(and(observationWindowJoin, sql`unixepoch(${windows.resetsAt}) > 0`));
  const assessed = database.$with("assessed").as(
    database
      .select({
        insertion_order: sql<number>`${observations}.rowid`.as("insertion_order"),
        producer_id: observations.producerId,
        sample_id: observations.sampleId,
        source: observations.source,
        account: observations.account,
        observer_machine: observations.observerMachine,
        sampled_at: observations.sampledAt,
        interval_seconds: observations.intervalSeconds,
        status: observations.status,
        time_anomaly: observations.timeAnomaly,
        error_summary: observations.errorSummary,
        ingested_at: observations.ingestedAt,
        is_anomaly: anomalyExpression().as("is_anomaly"),
      })
      .from(observations)
      .where(
        and(
          eq(observations.status, "ok"),
          sql`CASE WHEN ${observations.source} = 'agy'
          THEN coalesce((${lastDeadline}) > ${sampledEpoch}, 1) ELSE 1 END`,
        ),
      ),
  );
  const latestValid = database.$with("latest_valid").as(
    database
      .select({
        producer_id: assessed.producer_id,
        sample_id: assessed.sample_id,
        source: assessed.source,
        account: assessed.account,
        observer_machine: assessed.observer_machine,
        sampled_at: assessed.sampled_at,
        interval_seconds: assessed.interval_seconds,
        status: assessed.status,
        time_anomaly: assessed.time_anomaly,
        error_summary: assessed.error_summary,
        ingested_at: assessed.ingested_at,
        rank_number: sql<number>`ROW_NUMBER() OVER (
          PARTITION BY ${assessed.source}, ${assessed.account}
          ORDER BY ${assessed.sampled_at} DESC, ${assessed.ingested_at} DESC,
                   ${assessed.insertion_order} DESC
        )`.as("rank_number"),
      })
      .from(assessed)
      .where(eq(assessed.is_anomaly, 0)),
  );

  return database
    .with(assessed, latestValid)
    .select({
      producer_id: latestValid.producer_id,
      sample_id: latestValid.sample_id,
      source: latestValid.source,
      account: latestValid.account,
      observer_machine: latestValid.observer_machine,
      sampled_at: latestValid.sampled_at,
      interval_seconds: latestValid.interval_seconds,
      status: latestValid.status,
      time_anomaly: latestValid.time_anomaly,
      error_summary: latestValid.error_summary,
      ingested_at: latestValid.ingested_at,
      bucket_id: windows.bucketId,
      slot: windows.slot,
      label: windows.label,
      used_percent: windows.usedPercent,
      remaining_percent: windows.remainingPercent,
      window_status: windows.status,
      resets_at: windows.resetsAt,
      window_duration_mins: windows.windowDurationMins,
    })
    .from(latestValid)
    .leftJoin(
      windows,
      and(
        eq(windows.producerId, latestValid.producer_id),
        eq(windows.sampleId, latestValid.sample_id),
      ),
    )
    .where(eq(latestValid.rank_number, 1))
    .orderBy(
      asc(latestValid.source),
      asc(latestValid.account),
      asc(windows.bucketId),
      sql`CASE ${windows.slot}
        WHEN 'rolling' THEN 0
        WHEN '5h' THEN 1
        WHEN 'weekly' THEN 2
        WHEN 'monthly' THEN 3
        ELSE 4
      END`,
      asc(windows.slot),
    );
}

async function loadAttemptRows(database: BilanDb) {
  const assessed = database.$with("assessed").as(
    database
      .select({
        insertion_order: sql<number>`${observations}.rowid`.as("insertion_order"),
        producer_id: observations.producerId,
        sample_id: observations.sampleId,
        source: observations.source,
        account: observations.account,
        observer_machine: observations.observerMachine,
        sampled_at: observations.sampledAt,
        interval_seconds: observations.intervalSeconds,
        status: observations.status,
        time_anomaly: observations.timeAnomaly,
        error_summary: observations.errorSummary,
        ingested_at: observations.ingestedAt,
        is_anomaly: anomalyExpression().as("is_anomaly"),
      })
      .from(observations),
  );
  const ranked = database.$with("ranked").as(
    database
      .select({
        producer_id: assessed.producer_id,
        sample_id: assessed.sample_id,
        source: assessed.source,
        account: assessed.account,
        observer_machine: assessed.observer_machine,
        sampled_at: assessed.sampled_at,
        interval_seconds: assessed.interval_seconds,
        status: assessed.status,
        time_anomaly: assessed.time_anomaly,
        error_summary: assessed.error_summary,
        ingested_at: assessed.ingested_at,
        is_anomaly: assessed.is_anomaly,
        rank_number: sql<number>`ROW_NUMBER() OVER (
          PARTITION BY ${assessed.source}, ${assessed.account}, ${assessed.is_anomaly}
          ORDER BY ${assessed.sampled_at} DESC, ${assessed.ingested_at} DESC,
                   ${assessed.insertion_order} DESC
        )`.as("rank_number"),
      })
      .from(assessed),
  );

  return database
    .with(assessed, ranked)
    .select({
      producer_id: ranked.producer_id,
      sample_id: ranked.sample_id,
      source: ranked.source,
      account: ranked.account,
      observer_machine: ranked.observer_machine,
      sampled_at: ranked.sampled_at,
      interval_seconds: ranked.interval_seconds,
      status: ranked.status,
      time_anomaly: ranked.time_anomaly,
      error_summary: ranked.error_summary,
      ingested_at: ranked.ingested_at,
      is_anomaly: ranked.is_anomaly,
      rank_number: ranked.rank_number,
    })
    .from(ranked)
    .where(
      or(
        and(eq(ranked.is_anomaly, 0), eq(ranked.rank_number, 1)),
        and(eq(ranked.is_anomaly, 1), lte(ranked.rank_number, MAX_ANOMALIES_PER_SUBJECT)),
      ),
    )
    .orderBy(
      asc(ranked.source),
      asc(ranked.account),
      asc(ranked.is_anomaly),
      desc(ranked.sampled_at),
      desc(ranked.ingested_at),
    );
}

/**
 * Latest valid quota per (source, account).
 *
 * The current view is built exclusively from the single latest observation with
 * `status = 'ok'`, no explicit `time_anomaly`, and no future-clock skew beyond
 * the allowed tolerance. Older samples are never merged into it, so a window
 * that disappeared from the latest sample disappears from the view.
 * Failed/empty attempts and anomalous observations are returned separately and
 * never converted into percentages or allowed to pin freshness to a future
 * clock.
 */
export async function getQuotaOverview(
  database: BilanDb,
  now: Date = new Date(),
): Promise<QuotaResponse> {
  const nowMs = now.getTime();
  const [validRows, attemptRows] = await Promise.all([
    loadLatestValidRows(database),
    loadAttemptRows(database),
  ]);

  const subjects = new Map<string, MutableSubject>();

  for (const row of validRows) {
    const subject = subjectFor(subjects, row.source, row.account);
    const latest = subject.latest_valid ?? validObservation(row, nowMs);
    subject.latest_valid = latest;
    const window = windowView(row, nowMs);
    if (window !== null) {
      latest.windows.push(window);
    }
  }

  for (const subject of subjects.values()) {
    const latest = subject.latest_valid;
    if (latest !== null) {
      latest.is_stale = isStale(
        latest.sample_age_seconds,
        latest.interval_seconds,
        latest.windows,
        nowMs,
      );
    }
  }

  for (const row of attemptRows) {
    const subject = subjectFor(subjects, row.source, row.account);
    if (row.is_anomaly === 0) {
      subject.latest_attempt = attemptView(row, nowMs);
    } else {
      subject.anomalies.push(attemptView(row, nowMs));
    }
  }

  return {
    generated_at: now.toISOString(),
    subjects: [...subjects.values()].sort(
      (left, right) =>
        left.source.localeCompare(right.source) || left.account.localeCompare(right.account),
    ),
  };
}

export const quotaRoutes = new Hono<{ Bindings: Env }>();

quotaRoutes.get("/api/v1/quotas", async (context) => {
  const now = new Date();
  const database = createDb(context.env.DB);
  const [quota, labels] = await Promise.all([
    getQuotaOverview(database, now),
    dashboardAccountLabels(database),
  ]);
  context.header("cache-control", "no-store");
  return context.json(projectQuotaOverview(quota, now, labels));
});
