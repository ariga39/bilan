export const QUOTA_RANGES = ["7d", "30d", "90d"] as const;
export type QuotaRange = (typeof QUOTA_RANGES)[number];

export function isQuotaRange(value: unknown): value is QuotaRange {
  return QUOTA_RANGES.some((range) => range === value);
}

export function isQuotaWeekCount(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 26;
}

export const QUOTA_HISTORY_WINDOWS = ["7d", "5h", "rolling", "monthly"] as const;
export type QuotaHistoryWindow = (typeof QUOTA_HISTORY_WINDOWS)[number];

export function isQuotaHistoryWindow(value: unknown): value is QuotaHistoryWindow {
  return QUOTA_HISTORY_WINDOWS.some((window) => window === value);
}

export interface QuotaHistoryInput {
  source: string;
  range: QuotaRange;
  window: QuotaHistoryWindow;
}

export interface WeeklyQuotaInput {
  source: string;
  weeks: number;
}

export const DEFAULT_QUOTA_RESET_LIMIT = 50;
export function isQuotaResetLimit(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 200;
}

export interface QuotaResetsInput {
  source?: string | undefined;
  range: QuotaRange;
  window?: QuotaHistoryWindow | undefined;
  midCycleOnly?: boolean | undefined;
  limit?: number | undefined;
}

export interface QuotaResetsResponse {
  generated_at: string;
  resets: Array<QuotaReset>;
}
export interface QuotaSeriesIdentity {
  source: string;
  account: string;
  bucket_id: string;
  slot: string;
}

interface Percentages {
  used_percent: number | null;
  remaining_percent: number | null;
}

export function effectiveRemaining(point: Percentages): number | null {
  return point.remaining_percent ?? (point.used_percent === null ? null : 100 - point.used_percent);
}

export function effectiveUsed(point: Percentages): number | null {
  return (
    point.used_percent ?? (point.remaining_percent === null ? null : 100 - point.remaining_percent)
  );
}

const WEEKLY_SLOTS = new Set(["weekly", "7d", "gemini-weekly", "3p-weekly"]);
const FIVE_HOUR_SLOTS = new Set(["short", "five-hour", "5h"]);

interface WindowDescriptor {
  window_duration_mins: number | null;
  slot: string;
  label?: string | null;
}

export function windowLabel(window: Pick<WindowDescriptor, "slot" | "label">): string {
  return window.label || window.slot;
}

export function isWeeklyWindow(window: WindowDescriptor): boolean {
  if (window.window_duration_mins !== null) {
    return window.window_duration_mins === 10_080;
  }
  const label = windowLabel(window).toLowerCase();
  return WEEKLY_SLOTS.has(window.slot) || label.includes("week") || label === "1w";
}

export function isFiveHourWindow(window: WindowDescriptor): boolean {
  if (window.window_duration_mins !== null) {
    return window.window_duration_mins === 300;
  }
  return FIVE_HOUR_SLOTS.has(window.slot) || windowLabel(window).toLowerCase().includes("5h");
}

export function quotaHistoryWindowLabel(slot: string): string {
  if (WEEKLY_SLOTS.has(slot)) {
    return "7d";
  }
  return FIVE_HOUR_SLOTS.has(slot) ? "5h" : slot;
}

export interface QuotaHistoryPoint extends Percentages {
  sampled_at: string;
  resets_at: string | null;
  status: string | null;
  reset_before: boolean;
}

export interface QuotaHistorySeries extends QuotaSeriesIdentity {
  window_duration_mins: number | null;
  points: Array<QuotaHistoryPoint>;
}

export interface QuotaReset extends QuotaSeriesIdentity {
  kind: "scheduled_reset" | "mid_cycle_reset";
  reset_scope: "full" | "partial" | null;
  window_start: string;
  detected_at: string;
  before_remaining_percent: number | null;
  after_remaining_percent: number | null;
  before_resets_at: string | null;
  after_resets_at: string | null;
  first_consumption?: { sampled_at: string; resets_at: string | null } | null;
}

export interface QuotaHistoryResponse extends QuotaResetsResponse {
  series: Array<QuotaHistorySeries>;
  available_windows: Array<{
    source: string;
    account: string;
    windows: Array<QuotaHistoryWindow>;
  }>;
}

export type WeeklyQuotaProjectionSource =
  | "cycle"
  | "interval_totals"
  | "hourly_aligned"
  | "hourly_interior"
  | "hourly_fallback"
  | "unavailable";

export interface WeeklyQuotaInterval {
  /** S: first valid quota observation in the cycle; exclusive replay start. */
  started_at: string;
  /** Last valid quota observation before the reset (ordinary cycle end). */
  ended_at: string;
  latest_resets_at: string | null;
  in_progress: boolean;
  /** `u_end - u_start`; the observed cycle delta, even when S is nonzero. */
  used_percent: number;
  started_by_reset: Pick<QuotaReset, "kind" | "reset_scope"> | null;
  /**
   * Priced request completions in `(S, L]` for replay, complete hourly buckets
   * in `[A, B)` for interior/aligned spans, or the hourly prefix ending by L
   * for a labelled fallback.
   */
  observed_usd: number | null;
  /**
   * `observed_usd / (projection_basis_percent / 100)`: an estimate of the full
   * quota, never exact spend.
   */
  implied_weekly_usd: number | null;
  /**
   * A: measured basis start. S for replay/fallback/ordinary cycles; a trusted
   * UTC hour boundary for hourly interior/aligned spans.
   */
  projection_basis_started_at: string | null;
  /**
   * B: measured basis end. L for replay/fallback, a trusted UTC hour boundary
   * for interior/aligned spans, and `ended_at` for ordinary cycles. Not always L;
   * L is the last valid observation below 100% before the first full observation.
   */
  projection_basis_ended_at: string | null;
  /**
   * `u_B - u_A`, the denominator for the actual projection source: replay and
   * fallback use `u_L - u_S`, interior/aligned use `u_B - u_A`, and ordinary
   * cycles use the observed cycle delta.
   */
  projection_basis_percent: number | null;
  projection_source: WeeklyQuotaProjectionSource;
  /**
   * True only when A = S, B = ended_at, and the measured basis is the full
   * observed cycle.
   */
  projection_complete: boolean;
  priced_ratio: number | null;
  top_models: Array<{ model: string; share: number }>;
  unpriced_models: Array<string>;
  status: "insufficient_sample" | "incomplete_pricing" | "partial" | "ok";
}

export interface WeeklyQuotaSeries extends QuotaSeriesIdentity {
  cycles: Array<WeeklyQuotaInterval>;
}

export interface WeeklyQuotaResponse {
  generated_at: string;
  series: Array<WeeklyQuotaSeries>;
}
