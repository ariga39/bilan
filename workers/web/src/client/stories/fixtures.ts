import {
  bucketAttributionForHourlyRange,
  bucketAttributionForMonth,
  cacheHitRate,
  localDateInTimeZone,
  rollingHourRangeUtc,
  usageRangeHours,
} from "@bilan/shared";
import type {
  BalanceHistoryPoint,
  BalanceHistoryResponse,
  BalanceProvider,
  BalanceView,
  BalanceWindowDelta,
  DailyUsageRow,
  MonthlyUsage,
  OverviewResponse,
  ProducerHealth,
  QuotaAttempt,
  QuotaObservation,
  QuotaSubject,
  QuotaWindow,
  UsageBreakdownRow,
  UsageCounters,
  UsageDailyResponse,
  UsageRangePoint,
  UsageRangeResponse,
  UsageRangeSeries,
  UsageRangeWindow,
  UsageTokenColumn,
  UsageValuation,
} from "@bilan/shared";
import { bucketValue } from "@bilan/shared/valuation";
import type { ModelRate, ValuationCounters } from "@bilan/shared/valuation";

import { estimateValue } from "../lib/usage-value";

/**
 * Storybook fixtures are synthetic and deterministic. They are only imported by
 * stories and the Storybook preview, never by the application entry point.
 */
export const FIXED_NOW = "2026-11-27T12:00:00Z";
export const FIXTURE_MONTH = "2026-11";
export const FIXTURE_TIMEZONE = "Asia/Shanghai";

const NOW = FIXED_NOW;
const DAY_MS = 86_400_000;

function isoAt(ms: number): string {
  return new Date(ms).toISOString().replace(".000Z", "Z");
}

interface CounterInput {
  unitCount: number;
  input: number | null;
  cached?: number | null;
  uncached?: number | null;
  cacheWrite?: number | null;
  output?: number | null;
  reasoning?: number | null;
  coverageGaps?: number;
}

function counters(input: CounterInput): UsageCounters {
  const optionalCounted = (value: number | null | undefined): number =>
    value === null || value === undefined ? 0 : input.unitCount;

  return {
    unit_count: input.unitCount,
    coverage_gaps: input.coverageGaps ?? 0,
    input_tokens: input.input,
    input_counted: optionalCounted(input.input),
    cached_tokens: input.cached ?? null,
    cached_counted: optionalCounted(input.cached),
    uncached_tokens: input.uncached ?? null,
    uncached_counted: optionalCounted(input.uncached),
    cache_write_tokens: input.cacheWrite ?? null,
    cache_write_counted: optionalCounted(input.cacheWrite),
    output_tokens: input.output ?? null,
    output_counted: optionalCounted(input.output),
    reasoning_tokens: input.reasoning ?? null,
    reasoning_counted: optionalCounted(input.reasoning),
  };
}

const fixtureRates = new Map<string, ModelRate>(
  (
    [
      ["codex/gpt-5", 1.25, 10, 0.125, null],
      ["codex/gpt-5.1-codex", 1.25, 10, 0.125, null],
      ["codex/gpt-5-mini", 0.25, 2, 0.025, null],
      ["opencode/deepseek-v4", 0.66, 1.98, 0.022, null],
      ["opencode/qwen3.8-max", 1.2, 6, 0.12, 5.7],
      ["agy/gemini-3-pro", 2, 12, 0.2, null],
      ["agy/gemini-3-flash", 0.5, 3, 0.05, null],
    ] as const
  ).map(([key, input, output, read, write]) => [
    key,
    {
      input_per_mtok: input,
      output_per_mtok: output,
      cache_read_per_mtok: read,
      cache_write_per_mtok: write,
    },
  ]),
);

function fixtureValuation(row: ValuationCounters, model: string): UsageValuation {
  const rate = fixtureRates.get(row.source + "/" + model);
  const usd = rate ? bucketValue(row, rate) : null;
  return { usd, priced: usd === null ? 0 : row.unit_count, missing: rate ? [] : [model] };
}

function usageRow(
  base: Omit<UsageBreakdownRow, "is_partial" | "partial_columns">,
  partialColumns: Array<UsageTokenColumn> = [],
): UsageBreakdownRow {
  return {
    ...base,
    valuation: fixtureValuation(base, base.model),
    is_partial: partialColumns.length > 0,
    partial_columns: partialColumns,
  };
}

function dailyRow(
  date: string,
  source: string,
  accountingBasis: string,
  values: CounterInput,
  partialColumns: Array<UsageTokenColumn> = [],
): DailyUsageRow {
  const totals = counters(values);
  return {
    source,
    accounting_basis: accountingBasis,
    unit_kind: "request",
    date,
    ...totals,
    valuation: fixtureValuation(
      { ...totals, source },
      source === "codex" ? "gpt-5" : "deepseek-v4",
    ),
    is_partial: partialColumns.length > 0,
    partial_columns: partialColumns,
  };
}

function delta(
  windowDays: 7 | 30,
  netDelta: number | null,
  reportedUsageDelta: number | null,
  coverage: BalanceWindowDelta["coverage"],
  coverageReason: BalanceWindowDelta["coverage_reason"],
  baselineSampledAt: string | null,
  actualIntervalSeconds: number | null,
  historyComplete: boolean,
): BalanceWindowDelta {
  return {
    window_days: windowDays,
    net_delta: netDelta,
    reported_usage_delta: reportedUsageDelta,
    reported_usage_delta_discontinuity: false,
    baseline_sampled_at: baselineSampledAt,
    actual_interval_seconds: actualIntervalSeconds,
    coverage,
    coverage_reason: coverageReason,
    history_complete: historyComplete,
  };
}

const PRODUCERS: Array<ProducerHealth> = [
  {
    producer_id: "pull-openrouter",
    display_name: "OpenRouter balance",
    mode: "pull",
    expected_interval_seconds: 1800,
    last_heartbeat_at: "2026-11-27T11:58:00Z",
    last_attempt_at: "2026-11-27T11:58:00Z",
    last_status: "ok",
    last_error: null,
    heartbeat_age_seconds: 120,
    is_stale: false,
  },
  {
    producer_id: "pull-deepseek",
    display_name: "DeepSeek balance",
    mode: "pull",
    expected_interval_seconds: 1800,
    last_heartbeat_at: "2026-11-27T09:50:00Z",
    last_attempt_at: "2026-11-27T09:50:00Z",
    last_status: "ok",
    last_error: null,
    heartbeat_age_seconds: 7800,
    is_stale: true,
  },
  {
    producer_id: "debitmetre-main",
    display_name: "debitmetre (Codex usage)",
    mode: "push",
    expected_interval_seconds: 3600,
    last_heartbeat_at: "2026-11-27T11:57:00Z",
    last_attempt_at: "2026-11-27T11:57:00Z",
    last_status: "ok",
    last_error: null,
    heartbeat_age_seconds: 180,
    is_stale: false,
  },
  {
    producer_id: "orihsus-main",
    display_name: "orihsus (OpenCode Go)",
    mode: "push",
    expected_interval_seconds: 300,
    last_heartbeat_at: "2026-11-27T11:59:00Z",
    last_attempt_at: "2026-11-27T11:59:00Z",
    last_status: "ok",
    last_error: null,
    heartbeat_age_seconds: 60,
    is_stale: false,
  },
  {
    producer_id: "telemetre-main",
    display_name: "telemetre (quota history)",
    mode: "push",
    expected_interval_seconds: 600,
    last_heartbeat_at: "2026-11-27T11:40:00Z",
    last_attempt_at: "2026-11-27T11:40:00Z",
    last_status: "error",
    last_error: "telemetre request failed (HTTP 502)",
    heartbeat_age_seconds: 1200,
    is_stale: true,
  },
];

const BALANCES: Array<BalanceView> = [
  {
    producer_id: "pull-openrouter",
    provider: "openrouter",
    account: "primary",
    currency: "USD",
    sampled_at: "2026-11-27T11:58:00Z",
    ingested_at: "2026-11-27T11:58:30Z",
    total_balance: 137.42,
    topped_up_balance: null,
    granted_balance: null,
    cumulative_usage: 412.58,
    credit_limit: 200,
    is_available: null,
    data_age_seconds: 120,
    is_stale: false,
    deltas: [
      delta(7, -12.34, 28.9, "full", null, "2026-11-20T11:58:00Z", 7 * 86_400 + 120, true),
      delta(30, 37.42, 175.3, "full", null, "2026-10-28T11:58:00Z", 30 * 86_400 + 120, true),
    ],
  },
  {
    producer_id: "pull-deepseek",
    provider: "deepseek",
    account: "primary",
    currency: "CNY",
    sampled_at: "2026-11-27T09:50:00Z",
    ingested_at: "2026-11-27T09:50:30Z",
    total_balance: 83.5,
    topped_up_balance: 80,
    granted_balance: 3.5,
    cumulative_usage: null,
    credit_limit: null,
    is_available: true,
    data_age_seconds: 7800,
    is_stale: true,
    deltas: [
      delta(7, -16.5, null, "full", null, "2026-11-20T09:50:00Z", 7 * 86_400, true),
      delta(30, null, null, "unavailable", "missing_baseline", null, null, false),
    ],
  },
];

function windowView(
  slot: string,
  {
    bucketId = "key-fp-1",
    label = null,
    status = "ok",
    ...values
  }: Partial<Omit<QuotaWindow, "bucket_id" | "slot" | "label" | "status">> & {
    bucketId?: string;
    label?: string | null;
    status?: QuotaWindow["status"];
  },
): QuotaWindow {
  return {
    bucket_id: bucketId,
    slot,
    label,
    status,
    used_percent: null,
    remaining_percent: null,
    resets_at: null,
    reset_in_seconds: null,
    window_duration_mins: null,
    ...values,
  };
}

function observation(
  sampleId: string,
  sampledAt: string,
  sampleAgeSeconds: number | null,
  windows: Array<QuotaWindow>,
  options: Partial<QuotaObservation> = {},
): QuotaObservation {
  return {
    sample_id: sampleId,
    observer_machine: "gateway-a",
    sampled_at: sampledAt,
    interval_seconds: 300,
    sample_age_seconds: sampleAgeSeconds,
    is_stale: false,
    status: "ok",
    time_anomaly: null,
    error_summary: null,
    windows,
    ...options,
  };
}

function attempt(
  sampleId: string,
  sampledAt: string,
  sampleAgeSeconds: number | null,
  options: Partial<QuotaAttempt> = {},
): QuotaAttempt {
  return {
    sample_id: sampleId,
    observer_machine: "gateway-a",
    sampled_at: sampledAt,
    sample_age_seconds: sampleAgeSeconds,
    status: "ok",
    time_anomaly: null,
    error_summary: null,
    ...options,
  };
}

const QUOTA_SUBJECTS: Array<QuotaSubject> = [
  {
    source: "opencode",
    account: "key-fp-1",
    latest_valid: observation("key-fp-1-valid", "2026-11-27T11:55:00Z", 300, [
      windowView("rolling", {
        bucketId: "key-fp-1",
        label: "primary-key",
        used_percent: 42.5,
        remaining_percent: 57.5,
        resets_at: "2026-11-27T12:15:00Z",
        reset_in_seconds: 900,
        window_duration_mins: 300,
      }),
      windowView("weekly", {
        bucketId: "key-fp-1",
        label: "primary-key",
        used_percent: 10,
        remaining_percent: 90,
        resets_at: "2026-12-01T00:00:00Z",
        reset_in_seconds: 302_400,
        window_duration_mins: 10_080,
      }),
    ]),
    latest_attempt: attempt("key-fp-1-valid", "2026-11-27T11:55:00Z", 300),
    anomalies: [],
  },
  {
    source: "opencode",
    account: "key-fp-2",
    latest_valid: observation(
      "key-fp-2-valid",
      "2026-11-20T12:00:01Z",
      604_799,
      [
        windowView("rolling", {
          bucketId: "key-fp-2",
          label: "secondary-key",
          used_percent: 95,
          remaining_percent: 5,
          resets_at: "2026-11-20T13:00:00Z",
          reset_in_seconds: 0,
          window_duration_mins: 300,
        }),
      ],
      { observer_machine: "gateway-b", is_stale: true },
    ),
    latest_attempt: attempt("key-fp-2-valid", "2026-11-20T12:00:01Z", 604_799, {
      observer_machine: "gateway-b",
    }),
    anomalies: [],
  },
  {
    source: "opencode",
    account: "key-fp-3",
    latest_valid: observation(
      "key-fp-3-valid",
      "2026-11-17T11:00:00Z",
      871_200,
      [
        windowView("rolling", {
          bucketId: "key-fp-3",
          label: "reappeared-key",
          used_percent: 70,
          remaining_percent: 30,
          resets_at: "2026-11-27T11:30:00Z",
          reset_in_seconds: 0,
          window_duration_mins: 300,
        }),
      ],
      { is_stale: true },
    ),
    latest_attempt: attempt("key-fp-3-error", "2026-11-27T11:57:00Z", 180, {
      status: "error",
      error_summary: "upstream_error",
    }),
    anomalies: [],
  },
  {
    source: "opencode",
    account: "key-fp-4",
    latest_valid: observation("key-fp-4-valid", "2026-11-20T12:00:00Z", 604_800, [
      windowView("rolling", {
        bucketId: "key-fp-4",
        used_percent: 60,
        remaining_percent: 40,
        resets_at: "2026-11-20T13:00:00Z",
        reset_in_seconds: 0,
      }),
    ]),
    latest_attempt: attempt("key-fp-4-valid", "2026-11-20T12:00:00Z", 604_800),
    anomalies: [],
  },
  {
    source: "opencode",
    account: "key-fp-5",
    latest_valid: observation("key-fp-5-valid", "2026-11-19T12:00:00Z", 691_200, [
      windowView("rolling", {
        bucketId: "key-fp-5",
        used_percent: 20,
        remaining_percent: 80,
      }),
    ]),
    latest_attempt: attempt("key-fp-5-valid", "2026-11-19T12:00:00Z", 691_200),
    anomalies: [],
  },
  {
    source: "opencode",
    account: "key-fp-6",
    latest_valid: null,
    latest_attempt: attempt("key-fp-6-error", "2026-11-17T12:00:00Z", 864_000, {
      status: "error",
      error_summary: "http_error",
    }),
    anomalies: [],
  },
  {
    source: "opencode",
    account: "key-fp-7",
    latest_valid: observation("key-fp-7-valid", "2026-11-18T12:00:00Z", 777_600, [
      windowView("rolling", {
        bucketId: "key-fp-7",
        used_percent: 50,
        remaining_percent: 50,
      }),
    ]),
    latest_attempt: attempt("key-fp-7-future", "2099-01-01T00:00:00Z", null, {
      time_anomaly: "future_clock_skew",
    }),
    anomalies: [
      attempt("key-fp-7-future", "2099-01-01T00:00:00Z", null, {
        time_anomaly: "future_clock_skew",
      }),
    ],
  },
  {
    source: "opencode",
    account: "key-fp-8",
    latest_valid: observation("key-fp-8-valid", "2026-11-20T11:59:00Z", 604_860, [
      windowView("rolling", {
        bucketId: "key-fp-8",
        used_percent: 10,
        remaining_percent: 90,
      }),
    ]),
    latest_attempt: attempt("key-fp-8-valid", "2026-11-20T11:59:00Z", 604_860),
    anomalies: [],
  },
  {
    source: "opencode",
    account: "key-fp-9",
    latest_valid: observation("key-fp-9-valid", "2026-10-28T12:00:00Z", 2_592_000, [
      windowView("rolling", {
        bucketId: "key-fp-9",
        used_percent: 30,
        remaining_percent: 70,
      }),
    ]),
    latest_attempt: attempt("key-fp-9-valid", "2026-10-28T12:00:00Z", 2_592_000),
    anomalies: [],
  },
  {
    source: "codex",
    account: "codex-main",
    latest_valid: observation(
      "codex-main-valid",
      "2026-11-27T11:58:00Z",
      120,
      [
        windowView("5h", {
          bucketId: "codex-5h",
          label: "primary",
          used_percent: 80,
          remaining_percent: 20,
          status: "limited",
          resets_at: "2026-11-27T12:10:00Z",
          reset_in_seconds: 600,
          window_duration_mins: 300,
        }),
      ],
      { observer_machine: "machine-a" },
    ),
    latest_attempt: attempt("codex-main-valid", "2026-11-27T11:58:00Z", 120, {
      observer_machine: "machine-a",
    }),
    anomalies: [],
  },
  {
    source: "agy",
    account: "agy-main",
    latest_valid: observation(
      "agy-main-valid",
      "2026-11-27T11:56:00Z",
      240,
      [
        windowView("five-hour", {
          bucketId: "Gemini",
          label: "5h",
          used_percent: 40,
          remaining_percent: 60,
          resets_at: "2026-11-27T16:00:00Z",
          reset_in_seconds: 14_400,
          window_duration_mins: 300,
        }),
        windowView("weekly", {
          bucketId: "Gemini",
          label: "7d",
          used_percent: 20,
          remaining_percent: 80,
          resets_at: "2026-12-03T00:00:00Z",
          reset_in_seconds: 432_000,
          window_duration_mins: 10_080,
        }),
      ],
      { observer_machine: "studio-a" },
    ),
    latest_attempt: attempt("agy-main-valid", "2026-11-27T11:56:00Z", 240, {
      observer_machine: "studio-a",
    }),
    anomalies: [
      attempt("agy-main-clock", "2026-11-27T13:05:00Z", null, {
        observer_machine: "studio-a",
        time_anomaly: "future_clock_skew",
      }),
    ],
  },
];

const MONTHLY_ROWS: Array<UsageBreakdownRow> = [
  usageRow({
    source: "codex",
    accounting_basis: "debitmetre-audit-v1",
    unit_kind: "request",
    actor_kind: "machine",
    actor_id: "machine-a",
    model: "gpt-5.1-codex",
    effort: "high",
    ...counters({
      unitCount: 96,
      input: 1_842_000,
      cached: 1_310_000,
      uncached: 532_000,
      cacheWrite: 0,
      output: 96_400,
      reasoning: 28_900,
    }),
  }),
  usageRow({
    source: "codex",
    accounting_basis: "debitmetre-audit-v1",
    unit_kind: "request",
    actor_kind: "machine",
    actor_id: "machine-a",
    model: "gpt-5.1-codex",
    effort: "low",
    ...counters({
      unitCount: 54,
      input: 512_000,
      cached: 338_000,
      uncached: 174_000,
      cacheWrite: 0,
      output: 37_800,
      reasoning: 8100,
    }),
  }),
  usageRow(
    {
      source: "codex",
      accounting_basis: "debitmetre-audit-v1",
      unit_kind: "request",
      actor_kind: "machine",
      actor_id: "machine-b",
      model: "gpt-5-mini",
      effort: "",
      ...counters({
        unitCount: 23,
        input: null,
        output: 18_400,
        coverageGaps: 2,
      }),
    },
    ["input_tokens", "cached_tokens", "uncached_tokens", "cache_write_tokens"],
  ),
  usageRow({
    source: "opencode",
    accounting_basis: "orihsus-audit-v1",
    unit_kind: "request",
    actor_kind: "identity",
    actor_id: "key-fp-1",
    model: "deepseek-v4",
    effort: "",
    ...counters({
      unitCount: 312,
      input: 2_640_000,
      cached: 1_950_000,
      uncached: 690_000,
      cacheWrite: 0,
      output: 214_000,
      reasoning: 61_000,
    }),
  }),
  usageRow({
    source: "opencode",
    accounting_basis: "orihsus-audit-v1",
    unit_kind: "request",
    actor_kind: "identity",
    actor_id: "key-fp-1",
    model: "deepseek-v4",
    effort: "low",
    ...counters({
      unitCount: 41,
      input: 286_000,
      cached: 201_000,
      uncached: 85_000,
      cacheWrite: 0,
      output: 22_700,
      reasoning: 4300,
    }),
  }),
  usageRow(
    {
      source: "opencode",
      accounting_basis: "orihsus-audit-v1",
      unit_kind: "request",
      actor_kind: "identity",
      actor_id: "key-fp-2",
      model: "qwen3.8-max",
      effort: "high",
      ...counters({
        unitCount: 87,
        input: 712_000,
        cached: null,
        uncached: 712_000,
        cacheWrite: null,
        output: 55_300,
        reasoning: 21_400,
      }),
    },
    ["cached_tokens", "cache_write_tokens"],
  ),
];

const DAILY_ROWS: Array<DailyUsageRow> = [
  dailyRow("2026-11-23", "codex", "debitmetre-audit-v1", {
    unitCount: 14,
    input: 184_000,
    cached: 121_000,
    uncached: 63_000,
    cacheWrite: 0,
    output: 12_600,
    reasoning: 3100,
  }),
  dailyRow("2026-11-24", "codex", "debitmetre-audit-v1", {
    unitCount: 22,
    input: 302_000,
    cached: 201_000,
    uncached: 101_000,
    cacheWrite: 0,
    output: 19_800,
    reasoning: 5400,
  }),
  dailyRow("2026-11-24", "opencode", "orihsus-audit-v1", {
    unitCount: 38,
    input: 418_000,
    cached: 290_000,
    uncached: 128_000,
    cacheWrite: 0,
    output: 31_500,
    reasoning: 8900,
  }),
  dailyRow("2026-11-25", "codex", "debitmetre-audit-v1", {
    unitCount: 19,
    input: 271_000,
    cached: 180_000,
    uncached: 91_000,
    cacheWrite: 0,
    output: 17_200,
    reasoning: 4700,
  }),
  dailyRow(
    "2026-11-25",
    "opencode",
    "orihsus-audit-v1",
    {
      unitCount: 44,
      input: 506_000,
      cached: null,
      uncached: 506_000,
      cacheWrite: null,
      output: 38_400,
      reasoning: 10_200,
      coverageGaps: 1,
    },
    ["cached_tokens", "cache_write_tokens"],
  ),
  dailyRow("2026-11-26", "codex", "debitmetre-audit-v1", {
    unitCount: 27,
    input: 368_000,
    cached: 249_000,
    uncached: 119_000,
    cacheWrite: 0,
    output: 24_100,
    reasoning: 6800,
  }),
  dailyRow("2026-11-26", "opencode", "orihsus-audit-v1", {
    unitCount: 56,
    input: 641_000,
    cached: 442_000,
    uncached: 199_000,
    cacheWrite: 0,
    output: 47_300,
    reasoning: 12_500,
  }),
  dailyRow("2026-11-27", "codex", "debitmetre-audit-v1", {
    unitCount: 11,
    input: 149_000,
    cached: 98_000,
    uncached: 51_000,
    cacheWrite: 0,
    output: 10_400,
    reasoning: 2900,
  }),
];

const RANGE_HOUR_MS = 3_600_000;

function rangePoint(
  start: string,
  date: string,
  values: CounterInput,
  includesCurrentHour: boolean,
  valuation?: UsageRangePoint["valuation"],
): UsageRangePoint {
  const countersValue = counters(values);
  const point: UsageRangePoint = {
    ...countersValue,
    start,
    date,
    cache_hit_rate: cacheHitRate(countersValue),
    is_partial: false,
    partial_columns: [],
    includes_current_hour: includesCurrentHour,
  };
  if (valuation !== undefined) {
    point.valuation = valuation;
  }
  return point;
}

function pointValuation(
  source: "codex" | "opencode",
  values: CounterInput,
  index = 0,
): UsageValuation {
  const model = source === "codex" ? (index % 4 === 3 ? "gpt-5-mini" : "gpt-5") : "deepseek-v4";
  return fixtureValuation({ ...counters(values), source }, model);
}

function sumRangeCounters(points: ReadonlyArray<UsageRangePoint>): UsageCounters {
  const totals = counters({ unitCount: 0, input: null });
  for (const point of points) {
    totals.unit_count += point.unit_count;
    totals.coverage_gaps += point.coverage_gaps;
    for (const column of [
      "input_tokens",
      "cached_tokens",
      "uncached_tokens",
      "cache_write_tokens",
      "output_tokens",
      "reasoning_tokens",
    ] as const) {
      if (point[column] !== null) {
        totals[column] = (totals[column] ?? 0) + point[column];
      }
    }
    totals.input_counted += point.input_counted;
    totals.cached_counted += point.cached_counted;
    totals.uncached_counted += point.uncached_counted;
    totals.cache_write_counted += point.cache_write_counted;
    totals.output_counted += point.output_counted;
    totals.reasoning_counted += point.reasoning_counted;
  }
  return totals;
}

function rangeSeries(
  source: string,
  accountingBasis: string,
  points: ReadonlyArray<UsageRangePoint>,
): UsageRangeSeries {
  const totals = sumRangeCounters(points);
  const { usd, priced, missing } = estimateValue(points);
  return {
    source,
    accounting_basis: accountingBasis,
    unit_kind: "request",
    points: [...points],
    totals: {
      ...totals,
      valuation: { usd, priced, missing },
      cache_hit_rate: cacheHitRate(totals),
      is_partial: false,
      partial_columns: [],
    },
  };
}

function hourlyRangeValues(source: "codex" | "opencode", index: number): CounterInput {
  const requests = source === "codex" ? 32 + ((index * 7) % 19) : 44 + ((index * 11) % 23);
  const inputPerRequest = source === "codex" ? 1800 : 2400;
  const input = requests * inputPerRequest + (index % 4) * 350;
  const cached = Math.round(input * (0.48 + (index % 5) * 0.04));
  const output = requests * (source === "codex" ? 210 : 260) + (index % 3) * 40;
  return {
    unitCount: requests,
    input,
    cached,
    uncached: input - cached,
    cacheWrite: 0,
    output,
    reasoning: Math.round(output / 4),
  };
}

function dailyRangeValues(source: "codex" | "opencode", index: number): CounterInput {
  const requests = source === "codex" ? 780 + ((index * 137) % 610) : 1020 + ((index * 211) % 880);
  const inputPerRequest = source === "codex" ? 1900 : 2550;
  const input = requests * inputPerRequest + (index % 5) * 2400;
  const cached = Math.round(input * (0.5 + (index % 4) * 0.05));
  const output = requests * (source === "codex" ? 205 : 255) + (index % 6) * 120;
  return {
    unitCount: requests,
    input,
    cached,
    uncached: input - cached,
    cacheWrite: 0,
    output,
    reasoning: Math.round(output / 4),
  };
}

function localDateSequence(start: string, end: string, timezone: string): Array<string> {
  const endDate = localDateInTimeZone(new Date(Date.parse(end) - 1).toISOString(), timezone);
  const dates: Array<string> = [];
  for (
    let day = Date.parse(`${localDateInTimeZone(start, timezone)}T00:00:00Z`);
    day <= Date.parse(`${endDate}T00:00:00Z`);
    day += DAY_MS
  ) {
    dates.push(new Date(day).toISOString().slice(0, 10));
  }
  return dates;
}

function rangeMetadata(
  timezone: string,
  window: UsageRangeWindow,
): Pick<
  UsageRangeResponse,
  | "generated_at"
  | "timezone"
  | "window"
  | "granularity"
  | "range_start"
  | "range_end"
  | "current_hour_start"
  | "bucket_attribution"
  | "bucket_attribution_note"
> {
  const range = rollingHourRangeUtc(new Date(FIXED_NOW), usageRangeHours(window));
  const granularity = window === "24h" ? "hour" : "day";
  const attribution =
    granularity === "day"
      ? bucketAttributionForHourlyRange(timezone, range)
      : { bucket_attribution: "exact" as const, bucket_attribution_note: null };
  return {
    generated_at: FIXED_NOW,
    timezone,
    window,
    granularity,
    range_start: range.start,
    range_end: range.end,
    current_hour_start: range.current_hour_start,
    ...attribution,
  };
}

export function buildPopulatedRange(
  timezone: string,
  window: UsageRangeWindow,
): UsageRangeResponse {
  const metadata = rangeMetadata(timezone, window);
  const currentDate = localDateInTimeZone(metadata.current_hour_start, timezone);
  const codexPoints: Array<UsageRangePoint> = [];
  const openCodePoints: Array<UsageRangePoint> = [];

  if (metadata.granularity === "hour") {
    const start = Date.parse(metadata.range_start);
    for (let index = 0; index < usageRangeHours(window); index += 1) {
      const timestamp = new Date(start + index * RANGE_HOUR_MS);
      const startIso = timestamp.toISOString().replace(".000Z", "Z");
      const date = localDateInTimeZone(startIso, timezone);
      const current = startIso === metadata.current_hour_start;
      const codexValues = hourlyRangeValues("codex", index);
      const openCodeValues = hourlyRangeValues("opencode", index);
      codexPoints.push(
        rangePoint(
          startIso,
          date,
          codexValues,
          current,
          pointValuation("codex", codexValues, index),
        ),
      );
      openCodePoints.push(
        rangePoint(
          startIso,
          date,
          openCodeValues,
          current,
          pointValuation("opencode", openCodeValues),
        ),
      );
    }
  } else {
    const dates = localDateSequence(metadata.range_start, metadata.range_end, timezone);
    dates.forEach((date, index) => {
      const start = date === dates[0] ? metadata.range_start : `${date}T00:00:00Z`;
      const current = date === currentDate;
      const codexValues = dailyRangeValues("codex", index);
      const openCodeValues = dailyRangeValues("opencode", index);
      codexPoints.push(
        rangePoint(start, date, codexValues, current, pointValuation("codex", codexValues, index)),
      );
      openCodePoints.push(
        rangePoint(
          start,
          date,
          openCodeValues,
          current,
          pointValuation("opencode", openCodeValues),
        ),
      );
    });
  }

  const series = [
    rangeSeries("codex", "debitmetre-audit-v1", codexPoints),
    rangeSeries("opencode", "orihsus-audit-v1", openCodePoints),
  ];
  return {
    ...metadata,
    series,
    rows: series.flatMap((item) => {
      const dimensions =
        item.source === "codex"
          ? [
              { actor_id: "machine-a", model: "gpt-5", effort: "high" },
              { actor_id: "machine-a", model: "gpt-5", effort: "low" },
              { actor_id: "machine-b", model: "gpt-5", effort: "high" },
              { actor_id: "machine-b", model: "gpt-5-mini", effort: "" },
            ]
          : [{ actor_id: "key-fp-1", model: "deepseek-v4", effort: "" }];
      return dimensions.map((dimension, index) =>
        usageRow({
          ...sumRangeCounters(item.points.filter((_, i) => i % dimensions.length === index)),
          source: item.source,
          accounting_basis: item.accounting_basis,
          unit_kind: item.unit_kind,
          actor_kind: item.source === "codex" ? "machine" : "identity",
          ...dimension,
        }),
      );
    }),
  };
}

export function buildAgyMixedRange(timezone: string, window: UsageRangeWindow): UsageRangeResponse {
  const base = buildPopulatedRange(timezone, window);
  const templatePoints = base.series[0]?.points ?? [];
  const agyPoints: Array<UsageRangePoint> = templatePoints
    .filter((_, index) => index % 3 !== 1)
    .map((point, index) =>
      rangePoint(
        point.start,
        point.date,
        { unitCount: 6 + ((index * 5) % 14), input: null },
        point.includes_current_hour,
      ),
    );
  const agyTotals = sumRangeCounters(agyPoints);
  const agySeries: UsageRangeSeries = {
    source: "agy",
    account: "agy-main",
    accounting_basis: "agy-step-v1",
    unit_kind: "step",
    points: agyPoints,
    totals: {
      ...agyTotals,
      cache_hit_rate: null,
      is_partial: false,
      partial_columns: [],
    },
  };
  const unpricedRow = usageRow({
    source: "opencode",
    accounting_basis: "orihsus-audit-v1",
    unit_kind: "request",
    actor_kind: "identity",
    actor_id: "key-fp-2",
    model: "deepseek-v4-pro-preview",
    effort: "",
    ...counters({
      unitCount: 18,
      input: 162_000,
      cached: 94_000,
      uncached: 68_000,
      cacheWrite: 0,
      output: 14_800,
      reasoning: 3200,
    }),
  });
  const agyRows: Array<UsageBreakdownRow> = [
    usageRow({
      source: "agy",
      account: "agy-main",
      accounting_basis: "agy-step-v1",
      unit_kind: "step",
      actor_kind: "machine",
      actor_id: "studio-a",
      model: "gemini-3-pro",
      effort: "",
      ...sumRangeCounters(agyPoints.filter((_, index) => index % 2 === 0)),
    }),
    usageRow({
      source: "agy",
      account: "agy-main",
      accounting_basis: "agy-step-v1",
      unit_kind: "step",
      actor_kind: "machine",
      actor_id: "laptop-b",
      model: "gemini-3-flash",
      effort: "",
      ...sumRangeCounters(agyPoints.filter((_, index) => index % 2 === 1)),
    }),
  ];
  return {
    ...base,
    series: [...base.series, agySeries],
    rows: [...base.rows, unpricedRow, ...agyRows],
  };
}

export function buildSparseRange(timezone: string, window: UsageRangeWindow): UsageRangeResponse {
  const metadata = rangeMetadata(timezone, window);
  const start = metadata.current_hour_start;
  const rows = MONTHLY_ROWS.filter((row) => row.is_partial);
  return {
    ...metadata,
    rows,
    series: rows.map((row) => {
      const totals = { ...row, cache_hit_rate: cacheHitRate(row) };
      return {
        source: row.source,
        accounting_basis: row.accounting_basis,
        unit_kind: row.unit_kind,
        totals,
        points: [
          {
            ...totals,
            start,
            date: localDateInTimeZone(start, timezone),
            includes_current_hour: true,
          },
        ],
      };
    }),
  };
}

export function buildEmptyRange(timezone: string, window: UsageRangeWindow): UsageRangeResponse {
  return { ...rangeMetadata(timezone, window), rows: [], series: [] };
}

function monthlyUsage(timezone: string, month: string): MonthlyUsage {
  const hasRows = month === FIXTURE_MONTH;
  return {
    timezone,
    month,
    ...bucketAttributionForMonth(month, timezone),
    latest_bucket_start: hasRows ? "2026-11-27T11:00:00Z" : null,
    data_age_seconds: hasRows ? 3600 : null,
    is_stale: false,
    source_freshness: hasRows
      ? [
          {
            source: "codex",
            latest_bucket_start: "2026-11-27T11:00:00Z",
            data_age_seconds: 3600,
            is_stale: false,
          },
          {
            source: "opencode",
            latest_bucket_start: "2026-11-27T10:00:00Z",
            data_age_seconds: 7200,
            is_stale: true,
          },
        ]
      : [],
    rows: hasRows ? MONTHLY_ROWS : [],
  };
}

export function buildPopulatedOverview(timezone: string, month: string): OverviewResponse {
  return {
    generated_at: NOW,
    producers: PRODUCERS,
    balances: BALANCES,
    usage: monthlyUsage(timezone, month),
    quotas: { generated_at: NOW, subjects: QUOTA_SUBJECTS },
  };
}

export function buildEmptyOverview(timezone: string, month: string): OverviewResponse {
  return {
    generated_at: NOW,
    producers: [],
    balances: [],
    usage: {
      timezone,
      month,
      ...bucketAttributionForMonth(month, timezone),
      latest_bucket_start: null,
      data_age_seconds: null,
      is_stale: false,
      source_freshness: [],
      rows: [],
    },
    quotas: { generated_at: NOW, subjects: [] },
  };
}

export function buildPopulatedDaily(timezone: string, month: string): UsageDailyResponse {
  return {
    timezone,
    month,
    ...bucketAttributionForMonth(month, timezone),
    rows: month === FIXTURE_MONTH ? DAILY_ROWS : [],
  };
}

export function buildEmptyDaily(timezone: string, month: string): UsageDailyResponse {
  return {
    timezone,
    month,
    ...bucketAttributionForMonth(month, timezone),
    rows: [],
  };
}

function historyPoints(
  start: string,
  stepDays: number,
  values: ReadonlyArray<number>,
): Array<BalanceHistoryPoint> {
  const startMs = Date.parse(start);
  return values.map((value, index) => {
    const sampledAt = isoAt(startMs + index * stepDays * DAY_MS);
    return {
      sampled_at: sampledAt,
      ingested_at: isoAt(Date.parse(sampledAt) + 60_000),
      total_balance: value,
      cumulative_usage: null,
    };
  });
}

export function buildPopulatedHistory(provider: BalanceProvider): BalanceHistoryResponse {
  if (provider === "openrouter") {
    return {
      provider,
      days: 30,
      series: [
        {
          account: "primary",
          currency: "USD",
          points: historyPoints(
            "2026-10-29T12:00:00Z",
            2,
            [
              152.1, 149.8, 145.2, 143.6, 151.4, 148.9, 144.3, 142.0, 139.6, 146.8, 144.1, 141.7,
              148.2, 140.5, 137.42,
            ],
          ),
        },
      ],
    };
  }

  return {
    provider,
    days: 30,
    series: [
      {
        account: "primary",
        currency: "CNY",
        points: historyPoints(
          "2026-10-30T09:50:00Z",
          3,
          [101.2, 98.4, 95.1, 93.8, 90.2, 88.7, 92.4, 89.1, 86.3, 83.5],
        ),
      },
    ],
  };
}

export function buildEmptyHistory(provider: BalanceProvider): BalanceHistoryResponse {
  return { provider, days: 30, series: [] };
}
