import type { OverviewResponse } from "@bilan/shared";

export const STORYBOOK_SCENARIOS = [
  "populated",
  "multi-account",
  "loading",
  "empty",
  "failure",
  "stale",
  "failed",
  "anomalous",
  "missing-reset",
  "funded-provider",
  "usage-agy-mixed",
  "usage-sparse",
] as const;
export type StorybookScenario =
  | (typeof STORYBOOK_SCENARIOS)[number]
  | "repo-valuation"
  | "masked-repo";

export function buildScenarioOverview(
  base: OverviewResponse,
  scenario: StorybookScenario,
): OverviewResponse {
  if (scenario === "stale") {
    return {
      ...base,
      quotas: {
        ...base.quotas,
        subjects: base.quotas.subjects.map((subject) =>
          subject.source === "opencode" && subject.account === "key-fp-1" && subject.latest_valid
            ? {
                ...subject,
                latest_valid: {
                  ...subject.latest_valid,
                  is_stale: true,
                  sample_age_seconds: 7200,
                },
              }
            : subject,
        ),
      },
    };
  }
  if (scenario === "failed") {
    return {
      ...base,
      quotas: {
        ...base.quotas,
        subjects: base.quotas.subjects.map((subject) =>
          subject.source === "opencode" && subject.account === "key-fp-1"
            ? {
                ...subject,
                latest_attempt: {
                  sample_id: "key-fp-1-failed",
                  observer_machine: "gateway-a",
                  sampled_at: "2026-11-27T11:59:00Z",
                  sample_age_seconds: 60,
                  status: "error",
                  time_anomaly: null,
                  error_summary: "upstream_error",
                },
              }
            : subject,
        ),
      },
    };
  }
  if (scenario === "anomalous") {
    return {
      ...base,
      quotas: {
        ...base.quotas,
        subjects: base.quotas.subjects.map((subject) =>
          subject.source === "opencode" && subject.account === "key-fp-1"
            ? {
                ...subject,
                anomalies: [
                  {
                    sample_id: "key-fp-1-clock",
                    observer_machine: "gateway-a",
                    sampled_at: "2026-11-27T13:05:00Z",
                    sample_age_seconds: null,
                    status: "ok",
                    time_anomaly: "future_clock_skew",
                    error_summary: null,
                  },
                ],
              }
            : subject,
        ),
      },
    };
  }
  if (scenario === "missing-reset") {
    return {
      ...base,
      quotas: {
        ...base.quotas,
        subjects: base.quotas.subjects.map((subject) =>
          subject.latest_valid
            ? {
                ...subject,
                latest_valid: {
                  ...subject.latest_valid,
                  windows: subject.latest_valid.windows.map((window) => ({
                    ...window,
                    resets_at: null,
                    reset_in_seconds: null,
                  })),
                },
              }
            : subject,
        ),
      },
    };
  }
  if (scenario === "usage-sparse") {
    return {
      ...base,
      usage: {
        ...base.usage,
        rows: base.usage.rows.filter((row) => row.is_partial),
      },
    };
  }
  if (scenario === "multi-account") {
    const codexPrimary = base.quotas.subjects.find((subject) => subject.source === "codex");
    const agyPrimary = base.quotas.subjects.find((subject) => subject.source === "agy");
    return {
      ...base,
      producers: [
        ...base.producers,
        {
          producer_id: "agy-workstation-a",
          display_name: "AGY workstation",
          mode: "push",
          expected_interval_seconds: 0,
          last_heartbeat_at: "2026-11-27T10:30:00Z",
          last_attempt_at: "2026-11-27T10:30:00Z",
          last_status: "ok",
          last_error: null,
          heartbeat_age_seconds: 5400,
          is_stale: false,
        },
      ],
      usage: {
        ...base.usage,
        source_freshness: [
          ...base.usage.source_freshness,
          {
            source: "agy",
            latest_bucket_start: "2026-11-27T10:00:00Z",
            data_age_seconds: 7200,
            is_stale: false,
          },
        ],
        rows: [
          ...base.usage.rows,
          {
            source: "agy",
            account: "agy-main",
            accounting_basis: "agy-step-v1",
            unit_kind: "step",
            actor_kind: "machine",
            actor_id: "studio-a",
            model: "gemini-3-pro",
            effort: "",
            unit_count: 148,
            coverage_gaps: 0,
            input_tokens: null,
            input_counted: 0,
            cached_tokens: null,
            cached_counted: 0,
            uncached_tokens: null,
            uncached_counted: 0,
            cache_write_tokens: null,
            cache_write_counted: 0,
            output_tokens: null,
            output_counted: 0,
            reasoning_tokens: null,
            reasoning_counted: 0,
            is_partial: false,
            partial_columns: [],
          },
        ],
      },
      quotas: {
        ...base.quotas,
        subjects: [
          ...base.quotas.subjects,
          ...(codexPrimary && codexPrimary.latest_valid
            ? [
                {
                  ...codexPrimary,
                  account: "codex-work",
                  latest_valid: {
                    ...codexPrimary.latest_valid,
                    sample_id: "codex-work-valid",
                    sample_age_seconds: 3600,
                    is_stale: true,
                    windows: codexPrimary.latest_valid.windows.map((window) => ({
                      ...window,
                      used_percent: 35,
                      remaining_percent: 65,
                      status: "ok" as const,
                    })),
                  },
                },
              ]
            : []),
          ...(agyPrimary && agyPrimary.latest_valid
            ? [
                {
                  ...agyPrimary,
                  account: "agy-work",
                  anomalies: [],
                  latest_valid: {
                    ...agyPrimary.latest_valid,
                    sample_id: "agy-work-valid",
                    sample_age_seconds: 420,
                    windows: [
                      ...agyPrimary.latest_valid.windows.map((window) => ({
                        ...window,
                        used_percent: 15,
                        remaining_percent: 85,
                      })),
                      {
                        bucket_id: "Claude and GPT models",
                        slot: "five-hour",
                        label: "5h",
                        used_percent: 10,
                        remaining_percent: 90,
                        status: "ok" as const,
                        resets_at: "2026-11-27T16:00:00Z",
                        reset_in_seconds: 14_400,
                        window_duration_mins: 300,
                      },
                    ],
                  },
                },
              ]
            : []),
        ],
      },
    };
  }
  if (scenario === "usage-agy-mixed") {
    return {
      ...base,
      usage: {
        ...base.usage,
        source_freshness: [
          ...base.usage.source_freshness,
          {
            source: "agy",
            latest_bucket_start: "2026-11-27T11:00:00Z",
            data_age_seconds: 3600,
            is_stale: false,
          },
        ],
      },
    };
  }
  if (scenario === "funded-provider") {
    return {
      ...base,
      balances: base.balances.map((balance) =>
        balance.provider === "openrouter"
          ? {
              ...balance,
              total_balance: 487.25,
              credit_limit: 500,
              cumulative_usage: 512.75,
            }
          : balance,
      ),
    };
  }
  return base;
}
