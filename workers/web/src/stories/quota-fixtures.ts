import { isFiveHourWindow, QUOTA_HISTORY_WINDOWS } from "@bilan/shared";
import type {
  QuotaHistoryResponse,
  QuotaHistorySeries,
  QuotaHistoryInput,
  QuotaHistoryWindow,
  QuotaReset,
  QuotaSeriesIdentity,
  WeeklyQuotaResponse,
  WeeklyQuotaInterval,
} from "@bilan/shared";

import { FIXED_NOW } from "./fixtures";

export type QuotaStory = "default" | "mid-cycle" | "insufficient" | "multi-account" | "empty";

const HOUR = 3_600_000;
const now = Date.parse(FIXED_NOW);
const timestamp = (hours: number) => new Date(now + hours * HOUR).toISOString();

const codex = {
  source: "codex",
  account: "codex-main",
  bucket_id: "Codex",
  slot: "secondary",
} as const;
const gemini = {
  source: "agy",
  account: "agy-main",
  bucket_id: "Gemini Models",
  slot: "gemini-weekly",
} as const;
const thirdParty = { ...gemini, bucket_id: "Claude and GPT models", slot: "3p-weekly" } as const;
const go = {
  source: "opencode",
  account: "key-fp-1",
  bucket_id: "OpenCode Go",
  slot: "weekly",
} as const;

function weeklyPools(scenario: QuotaStory): Array<QuotaSeriesIdentity> {
  if (scenario === "empty") {
    return [];
  }
  if (scenario === "multi-account") {
    return [
      codex,
      { ...codex, account: "codex-work" },
      gemini,
      thirdParty,
      { ...gemini, account: "agy-work" },
    ];
  }
  return [codex, gemini, thirdParty];
}

export function quotaHistoryFixture(
  { range, source, window }: QuotaHistoryInput,
  scenario: QuotaStory,
): QuotaHistoryResponse {
  const start = now - Number.parseInt(range, 10) * 24 * HOUR;
  const series: Array<QuotaHistorySeries> = [];
  const resets: Array<QuotaReset> = [];
  for (const identity of [...weeklyPools(scenario), ...(scenario === "empty" ? [] : [go])].filter(
    (item) => item.source === source,
  )) {
    const points: QuotaHistorySeries["points"] = [];
    const mid =
      scenario === "mid-cycle" &&
      identity.source === "agy" &&
      identity.bucket_id === "Gemini Models";
    const point = (hour: number, remaining: number, resetHour: number, reset_before = false) => {
      const sampled_at = timestamp(hour);
      if (Date.parse(sampled_at) >= start) {
        points.push({
          sampled_at,
          remaining_percent: remaining,
          used_percent: 100 - remaining,
          resets_at: timestamp(resetHour),
          status: "ok",
          reset_before,
        });
      }
    };
    const reset = (
      previous: number,
      hour: number,
      before: number,
      after: number,
      oldReset: number,
      nextReset: number,
      kind: QuotaReset["kind"],
    ) => {
      const detected_at = timestamp(hour);
      if (Date.parse(timestamp(previous)) < start) {
        return;
      }
      resets.push({
        ...identity,
        kind,
        reset_scope: kind === "mid_cycle_reset" ? "full" : null,
        window_start: timestamp(previous),
        detected_at,
        before_remaining_percent: before,
        after_remaining_percent: after,
        before_resets_at: timestamp(oldReset),
        after_resets_at: timestamp(nextReset),
      });
    };
    for (let week = 12; week >= 0; week -= 1) {
      const shift = -72 - week * 168;
      const resetAt = shift + 168;
      if (week < 12) {
        reset(shift - 2, shift + 2, 15, 96, shift, resetAt, "scheduled_reset");
      }
      point(shift + 2, 96, resetAt, week < 12 && Date.parse(timestamp(shift - 2)) >= start);
      point(shift + 24, mid && week === 0 ? 61 : 83, resetAt);
      if (mid && week === 0) {
        reset(shift + 24, shift + 28, 61, 100, resetAt, resetAt, "mid_cycle_reset");
        point(shift + 28, 100, resetAt, true);
      }
      point(shift + 48, 73, resetAt);
      if (week === 0) {
        point(0, scenario === "insufficient" ? 94 : 58, resetAt);
      } else {
        point(shift + 144, 36, resetAt);
        point(shift + 166, 15, resetAt);
      }
    }
    if (scenario === "insufficient") {
      for (const sample of points) {
        if (Date.parse(sample.sampled_at) > now - 72 * HOUR) {
          sample.remaining_percent = Math.max(92, sample.remaining_percent ?? 92);
          sample.used_percent = 100 - sample.remaining_percent;
        }
      }
    }
    series.push({ ...identity, window_duration_mins: 10_080, points });
    if (identity.source === "opencode") {
      series.push({
        ...identity,
        slot: "rolling",
        window_duration_mins: null,
        points: [92, 87, 89, 78, 70].map((remaining_percent, index) => ({
          sampled_at: timestamp(index - 4),
          remaining_percent,
          used_percent: 100 - remaining_percent,
          resets_at: null,
          status: "ok",
          reset_before: false,
        })),
      });
    } else if (identity.bucket_id !== "Claude and GPT models") {
      series.push({
        ...identity,
        slot: "five-hour",
        window_duration_mins: 300,
        points: [91, 80, 74, 63, 55].map((remaining_percent, i) => ({
          sampled_at: timestamp(i - 4),
          remaining_percent,
          used_percent: 100 - remaining_percent,
          resets_at: timestamp(1),
          status: "ok",
          reset_before: false,
        })),
      });
    }
  }
  const kinds = new Map<string, Set<QuotaHistoryWindow>>();
  for (const item of series) {
    const windows = kinds.get(item.account) ?? new Set<QuotaHistoryWindow>();
    windows.add(historyWindow(item));
    kinds.set(item.account, windows);
  }
  return {
    generated_at: FIXED_NOW,
    series: series.filter((item) => window === historyWindow(item)),
    resets:
      window === "7d" ? resets.sort((a, b) => b.detected_at.localeCompare(a.detected_at)) : [],
    available_windows: Array.from(kinds, ([account, windows]) => ({
      source,
      account,
      windows: QUOTA_HISTORY_WINDOWS.filter((kind) => windows.has(kind)),
    })),
  };
}

function historyWindow(item: QuotaHistorySeries): QuotaHistoryWindow {
  if (item.slot === "rolling") {
    return "rolling";
  }
  return isFiveHourWindow(item) ? "5h" : "7d";
}

export function weeklyQuotaFixture(weeks: number, scenario: QuotaStory): WeeklyQuotaResponse {
  const cycleCount = Math.min(weeks, 12);
  return {
    generated_at: FIXED_NOW,
    series: weeklyPools(scenario).map((identity, pool) => ({
      ...identity,
      cycles: Array.from({ length: cycleCount }, (_, index): Array<WeeklyQuotaInterval> => {
        const lookback = cycleCount - 1 - index;
        const start = -72 - lookback * 168;
        const in_progress = lookback === 0;
        const insufficient = (in_progress && scenario === "insufficient") || lookback === 5;
        const partial = lookback === 2 && pool === 2;
        const earlyReset =
          in_progress &&
          scenario === "mid-cycle" &&
          identity.source === "agy" &&
          identity.bucket_id === "Gemini Models";
        const used_percent = insufficient ? 3 : in_progress ? 38 : 81;
        const price = ([68, 83, 56, 102, 93, 74][index % 6] ?? 68) + pool * 9;
        const model =
          identity.source === "codex"
            ? "gpt-5.1-codex"
            : identity.bucket_id === "Gemini Models"
              ? "gemini-3-pro"
              : "claude-sonnet-4-6";
        const interval: WeeklyQuotaInterval = {
          started_at: timestamp(start + 2),
          ended_at: timestamp(in_progress ? 0 : start + 166),
          latest_resets_at: timestamp(start + 168),
          in_progress,
          used_percent,
          started_by_reset: index === 0 ? null : { kind: "scheduled_reset", reset_scope: null },
          observed_usd: (price * used_percent) / 100,
          implied_weekly_usd: insufficient ? null : price,
          projection_basis_started_at: timestamp(start + 2),
          projection_basis_ended_at: timestamp(in_progress ? 0 : start + 166),
          projection_basis_percent: used_percent,
          projection_source: "cycle",
          projection_complete: true,
          priced_ratio: partial ? 0.86 : 1,
          top_models: [{ model, share: partial ? 0.86 : 1 }],
          unpriced_models: partial ? ["gpt-preview-fixture"] : [],
          status: insufficient ? "insufficient_sample" : partial ? "partial" : "ok",
        };
        if (!earlyReset) {
          return [interval];
        }
        return [
          {
            ...interval,
            ended_at: timestamp(start + 24),
            in_progress: false,
            used_percent: 35,
            observed_usd: price * 0.35,
            projection_basis_ended_at: timestamp(start + 24),
            projection_basis_percent: 35,
          },
          {
            ...interval,
            started_at: timestamp(start + 28),
            started_by_reset: { kind: "mid_cycle_reset", reset_scope: "full" },
            used_percent: 42,
            observed_usd: price * 0.42,
            projection_basis_started_at: timestamp(start + 28),
            projection_basis_percent: 42,
          },
        ];
      }).flat(),
    })),
  };
}
