import { effectiveRemaining, effectiveUsed } from "@bilan/shared";
import type {
  QuotaHistoryPoint,
  QuotaHistoryWindow,
  QuotaReset,
  QuotaSeriesIdentity,
} from "@bilan/shared";
import { quotaObservations as observations, quotaWindows as windows } from "@bilan/shared/db";
import { and, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";

import { QUOTA_SOURCES } from "../../plugins";

export const DAY_MS = 86_400_000;
export type QuotaSample = Omit<QuotaHistoryPoint, "reset_before">;

export const observationIdentity = {
  source: sql<string>`${observations.source}`,
  account: observations.account,
  bucket_id: windows.bucketId,
  slot: windows.slot,
};

export const sampleFields = {
  sampled_at: observations.sampledAt,
  used_percent: windows.usedPercent,
  remaining_percent: windows.remainingPercent,
  resets_at: sql<
    string | null
  >`CASE WHEN unixepoch(${windows.resetsAt}, 'subsec') > 0 THEN ${windows.resetsAt} END`,
  status: windows.status,
};

export const observationWindowJoin = and(
  eq(observations.producerId, windows.producerId),
  eq(observations.sampleId, windows.sampleId),
);

export const sampledEpoch = sql<number>`unixepoch(${observations.sampledAt}, 'subsec')`;
export const ingestedEpoch = sql<number>`unixepoch(${observations.ingestedAt}, 'subsec')`;
export const trustworthyClock = and(
  isNull(observations.timeAnomaly),
  lte(sampledEpoch, sql<number>`${ingestedEpoch} + 300`),
);

export function sampledBetween(start: Date, end: Date) {
  // Ingest stores seconds-only UTC; old data and callers can also have fractional
  // seconds. The prefix bounds cover both spellings and the epoch checks settle
  // the exact boundaries without giving up the source/status/time index.
  return and(
    gte(observations.sampledAt, start.toISOString().slice(0, 19)),
    lte(observations.sampledAt, end.toISOString().slice(0, 19) + "Z"),
    gte(sampledEpoch, start.getTime() / 1000),
    lte(sampledEpoch, end.getTime() / 1000),
  );
}

export function validObservations(start: Date, now: Date, source?: string) {
  return and(
    source === undefined
      ? inArray(observations.source, [...QUOTA_SOURCES])
      : eq(observations.source, source),
    eq(observations.status, "ok"),
    sampledBetween(start, now),
    trustworthyClock,
  );
}

function durationMatches(minutes: number, slots: Array<string>) {
  return or(
    eq(windows.windowDurationMins, minutes),
    and(isNull(windows.windowDurationMins), inArray(windows.slot, slots)),
  );
}

export const weeklyWindow = durationMatches(10_080, ["weekly", "7d", "gemini-weekly", "3p-weekly"]);
const fiveHourWindow = durationMatches(300, ["5h", "five-hour", "short"]);
const monthlyWindow = durationMatches(43_200, ["monthly", "30d"]);
const rollingWindow = eq(windows.slot, "rolling");
export const windowKind = sql<QuotaHistoryWindow | null>`CASE
  WHEN ${weeklyWindow} THEN '7d'
  WHEN ${fiveHourWindow} THEN '5h'
  WHEN ${monthlyWindow} THEN 'monthly'
  WHEN ${rollingWindow} THEN 'rolling'
END`;

export function windowMatches(window: QuotaHistoryWindow) {
  switch (window) {
    case "7d":
      return weeklyWindow;
    case "5h":
      return fiveHourWindow;
    case "monthly":
      return monthlyWindow;
    case "rolling":
      return and(rollingWindow, eq(windowKind, "rolling"));
  }
}

export function quotaSeriesKey(identity: QuotaSeriesIdentity) {
  return `${identity.source}\u0000${identity.account}\u0000${identity.bucket_id}\u0000${identity.slot}`;
}

export function detectQuotaReset(
  identity: QuotaSeriesIdentity,
  prev: QuotaSample,
  curr: QuotaSample,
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
