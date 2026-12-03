import { producers } from "@bilan/shared/db";
import type { BilanDb } from "@bilan/shared/db";
import { asc, sql } from "drizzle-orm";

import { ageSeconds } from "@bilan/shared";

export async function loadProducers(database: BilanDb) {
  return database
    .select({
      producer_id: sql<string>`${producers.producerId}`,
      mode: producers.mode,
      display_name: producers.displayName,
      expected_interval_seconds: producers.expectedIntervalSeconds,
      last_heartbeat_at: producers.lastHeartbeatAt,
      last_attempt_at: producers.lastAttemptAt,
      last_status: producers.lastStatus,
      last_error: producers.lastError,
    })
    .from(producers)
    .orderBy(asc(producers.producerId));
}

type ProducerRow = Awaited<ReturnType<typeof loadProducers>>[number];

function producerStatus(value: string | null): "ok" | "error" | null {
  return value === "ok" || value === "error" ? value : null;
}

export function toProducerHealth(row: ProducerRow, nowMs: number) {
  const heartbeatAge = row.last_heartbeat_at ? ageSeconds(nowMs, row.last_heartbeat_at) : null;
  const staleAfter = row.expected_interval_seconds * 2;

  return {
    producer_id: row.producer_id,
    display_name: row.display_name,
    mode: row.mode === "push" ? ("push" as const) : ("pull" as const),
    expected_interval_seconds: row.expected_interval_seconds,
    last_heartbeat_at: row.last_heartbeat_at,
    last_attempt_at: row.last_attempt_at,
    last_status: producerStatus(row.last_status),
    last_error: row.last_error,
    heartbeat_age_seconds: heartbeatAge,
    is_stale:
      row.expected_interval_seconds > 0 && (heartbeatAge === null || heartbeatAge > staleAfter),
  };
}

export function producerIntervals(rows: ReadonlyArray<ProducerRow>): Map<string, number> {
  return new Map(rows.map((row) => [row.producer_id, row.expected_interval_seconds]));
}
