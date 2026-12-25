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

const REPLAY_REVERT_MS = 10 * 60_000;
const REPLAY_DROP_PP = 5;
const REPLAY_EPSILON = 1e-6;
const NEAR_FULL_USED_PERCENT = 5;

function sameResetDeadline(left: QuotaSample, right: QuotaSample): boolean {
  if (left.resets_at === null || right.resets_at === null) {
    return false;
  }
  return Date.parse(left.resets_at) === Date.parse(right.resets_at);
}

function sameRemaining(left: QuotaSample, right: QuotaSample): boolean {
  const leftRemaining = effectiveRemaining(left);
  const rightRemaining = effectiveRemaining(right);
  return (
    leftRemaining !== null &&
    rightRemaining !== null &&
    Math.abs(leftRemaining - rightRemaining) <= REPLAY_EPSILON
  );
}

function dropsByReplayThreshold(previous: QuotaSample, current: QuotaSample): boolean {
  const previousUsed = effectiveUsed(previous);
  const currentUsed = effectiveUsed(current);
  return (
    previousUsed !== null && currentUsed !== null && currentUsed <= previousUsed - REPLAY_DROP_PP
  );
}

function crossesScheduledReset(previous: QuotaSample, current: QuotaSample): boolean {
  if (previous.resets_at === null) {
    return false;
  }
  const reset = Date.parse(previous.resets_at);
  return Date.parse(previous.sampled_at) < reset && reset <= Date.parse(current.sampled_at);
}

function returnedToBaseline(sample: QuotaSample, baseline: QuotaSample): boolean {
  const used = effectiveUsed(sample);
  const baselineUsed = effectiveUsed(baseline);
  return used !== null && baselineUsed !== null && used >= baselineUsed - REPLAY_EPSILON;
}

/**
 * AGY weekly readings from different observers can briefly jump back up.
 * A near-full jump might be a reset, so require an exact earlier reading
 * before treating it as a replay. A low can also repeat a superseded deadline.
 */
export class StaleReplayFilter {
  private pending: Array<QuotaSample> = [];
  private baseline: QuotaSample | null = null;
  private pendingSince = 0;
  private previous: QuotaSample | null = null;
  private superseded: QuotaSample | null = null;
  private beforeRefill: QuotaSample | null = null;
  private nearFullReadings = new Set<number>();

  push(sample: QuotaSample): Array<QuotaSample> {
    // A delayed observer can report an already expired week while the current
    // week is still running. It must not replace the baseline for the next read.
    if (this.previous?.resets_at && sample.resets_at && effectiveUsed(sample) !== null) {
      const time = Date.parse(sample.sampled_at);
      if (Date.parse(sample.resets_at) <= time && time < Date.parse(this.previous.resets_at)) {
        return [];
      }
    }
    if (this.pending.length > 0) {
      return this.resolvePending(sample);
    }
    if (this.previous !== null && this.isReplayCandidate(sample)) {
      this.pending = [sample];
      this.baseline = this.previous;
      this.pendingSince = Date.parse(sample.sampled_at);
      return [];
    }
    this.accept(sample);
    return [sample];
  }

  flush(): Array<QuotaSample> {
    if (this.pending.length === 0) {
      return [];
    }
    const pending = this.pending;
    this.pending = [];
    this.baseline = null;
    for (const sample of pending) {
      this.accept(sample);
    }
    return pending;
  }

  private isReplayCandidate(sample: QuotaSample): boolean {
    const previous = this.previous;
    if (!previous || crossesScheduledReset(previous, sample)) {
      return false;
    }
    if (sameResetDeadline(previous, sample)) {
      if (dropsByReplayThreshold(sample, previous)) {
        return this.beforeRefill !== null && sameRemaining(sample, this.beforeRefill);
      }
      const remaining = effectiveRemaining(sample);
      return (
        dropsByReplayThreshold(previous, sample) &&
        remaining !== null &&
        (remaining < 100 - NEAR_FULL_USED_PERCENT || this.nearFullReadings.has(remaining))
      );
    }
    return (
      this.superseded !== null &&
      sameResetDeadline(this.superseded, sample) &&
      previous.resets_at !== null &&
      sample.resets_at !== null &&
      Date.parse(sample.resets_at) < Date.parse(previous.resets_at) &&
      dropsByReplayThreshold(sample, previous)
    );
  }

  private resolvePending(sample: QuotaSample): Array<QuotaSample> {
    const baseline = this.baseline;
    const first = this.pending[0];
    const time = Date.parse(sample.sampled_at);
    const promptly = time - this.pendingSince <= REPLAY_REVERT_MS;
    if (
      baseline !== null &&
      first !== undefined &&
      promptly &&
      !crossesScheduledReset(baseline, sample) &&
      !crossesScheduledReset(first, sample)
    ) {
      if (sameResetDeadline(sample, first) && sameRemaining(sample, first)) {
        this.pending.push(sample);
        return [];
      }
      const replayedLow =
        sameResetDeadline(first, baseline) && dropsByReplayThreshold(first, baseline);
      // A missing reading or small lag cannot confirm a replay. Keep the
      // original deadline and preserve gaps even if the high is discarded.
      if (
        sameResetDeadline(first, baseline) &&
        sameResetDeadline(sample, baseline) &&
        (effectiveUsed(sample) === null ||
          (!replayedLow &&
            !returnedToBaseline(sample, baseline) &&
            !dropsByReplayThreshold(baseline, sample)))
      ) {
        this.pending.push(sample);
        return [];
      }
      if (
        sameResetDeadline(sample, baseline) &&
        (replayedLow ? sameRemaining(sample, baseline) : returnedToBaseline(sample, baseline)) &&
        (sameResetDeadline(first, baseline) || dropsByReplayThreshold(first, sample))
      ) {
        const gaps = this.pending.filter((point) => effectiveUsed(point) === null);
        this.pending = [];
        this.baseline = null;
        this.accept(sample);
        return [...gaps, sample];
      }
    }
    // Preserve ambiguous or sustained changes.
    const flushed = this.pending;
    this.pending = [];
    this.baseline = null;
    for (const item of flushed) {
      this.accept(item);
    }
    return [...flushed, ...this.push(sample)];
  }

  private accept(sample: QuotaSample): void {
    const used = effectiveUsed(sample);
    if (used === null) {
      return;
    }
    if (
      this.previous &&
      !sameResetDeadline(this.previous, sample) &&
      dropsByReplayThreshold(this.previous, sample)
    ) {
      this.superseded = this.previous;
    }
    if (
      this.previous &&
      (!sameResetDeadline(this.previous, sample) || crossesScheduledReset(this.previous, sample))
    ) {
      this.nearFullReadings.clear();
      this.beforeRefill = null;
    } else if (
      this.previous &&
      used <= NEAR_FULL_USED_PERCENT &&
      dropsByReplayThreshold(this.previous, sample)
    ) {
      this.beforeRefill = this.previous;
    }
    const remaining = effectiveRemaining(sample);
    if (remaining !== null && remaining >= 100 - NEAR_FULL_USED_PERCENT) {
      this.nearFullReadings.add(remaining);
    }
    this.previous = sample;
  }
}

export function filterStaleSnapshotReplays(
  source: string,
  samples: ReadonlyArray<QuotaSample>,
): Array<QuotaSample> {
  if (source !== "agy") {
    return [...samples];
  }
  const filter = new StaleReplayFilter();
  const accepted: Array<QuotaSample> = [];
  for (const sample of samples) {
    accepted.push(...filter.push(sample));
  }
  accepted.push(...filter.flush());
  return accepted;
}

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
  window: QuotaHistoryWindow,
  prev: QuotaSample,
  curr: QuotaSample,
): QuotaReset | null {
  const before = effectiveUsed(prev);
  const after = effectiveUsed(curr);
  if (before === null || after === null) {
    return null;
  }
  const scheduled = crossesScheduledReset(prev, curr);
  const full = after <= NEAR_FULL_USED_PERCENT;
  const agyWeekly = identity.source === "agy" && window === "7d";
  if (!scheduled && (after > before - 5 || (agyWeekly && !full))) {
    return null;
  }
  return {
    ...identity,
    kind: scheduled ? "scheduled_reset" : "mid_cycle_reset",
    reset_scope: scheduled ? null : full ? "full" : "partial",
    window_start: prev.sampled_at,
    detected_at: curr.sampled_at,
    before_remaining_percent: effectiveRemaining(prev),
    after_remaining_percent: effectiveRemaining(curr),
    before_resets_at: prev.resets_at,
    after_resets_at: curr.resets_at,
  };
}
