import type { ActivityInput } from "../query/dashboard";
import type { ActivitySummary } from "../worker/activity";
import { FIXED_NOW } from "./fixtures";
const open = (
  pr_number: number,
  title: string,
  head_ref: string,
  repo_key = "acme/worker-api",
) => ({
  github_id: "open" + pr_number,
  repo_key,
  pr_number,
  title,
  head_ref,
  html_url: "https://github.com/" + repo_key + "/pull/" + pr_number,
  updated_at: "2026-11-26T11:00:00Z",
  is_draft: 0,
  author_login: "octocat",
  additions: 48,
  deletions: 6,
  mergeable: "MERGEABLE",
  merge_state_status: "CLEAN",
  review_decision: "APPROVED",
  ci_head_sha: "abc",
  head_sha: "abc",
  ci_state: "SUCCESS",
  failed_checks: [],
  reasons: [],
});

type Source = NonNullable<ActivitySummary["repos"][number]["usage"]>["by_source"][number];
const codex: Source = {
  source: "codex",
  accounting_basis: "codex-rollout-v1",
  unit_kind: "response",
  unit_count: 30,
  priced_units: 30,
  eligible_units: 30,
  coverage_gaps: 0,
  input_tokens: 1_000_000,
  cached_tokens: 400_000,
  output_tokens: 200_000,
  is_partial: false,
  estimated_usd: 10,
  valuation_status: "complete",
  top_models: ["gpt-demo"],
};
const agy: Source = {
  source: "agy",
  accounting_basis: "agy-transcript-v1",
  unit_kind: "step",
  unit_count: 45,
  priced_units: 40,
  eligible_units: 45,
  coverage_gaps: 1,
  input_tokens: 200_000,
  cached_tokens: 60_000,
  output_tokens: 20_000,
  is_partial: true,
  estimated_usd: 2.5,
  valuation_status: "partial",
  top_models: ["gemini-demo", "gemini-preview"],
};

const reconciliation: ActivitySummary["reconciliation"] = [
  {
    source: "codex",
    unit_kind: "response",
    accounting_basis: "codex-rollout-v1",
    local_attribution_share: {
      named_units: 34,
      total_local_units: 40,
      unit_share_pct: 85,
      named_input_tokens: 2_000_000,
      total_local_input_tokens: 2_200_000,
      token_share_pct: 90.91,
    },
    client_vs_gateway_fleet_comparison: {
      status: "ok",
      gateway_units: 35,
      gateway_input_tokens: 2_000_000,
      unit_ratio_pct: 114.29,
      token_ratio_pct: 110,
      scope_note:
        "Fleet-wide comparison of codex-rollout-v1 and debitmetre-audit-v1. Coverage can differ, so subtraction is invalid.",
    },
  },
  {
    source: "agy",
    unit_kind: "step",
    accounting_basis: "agy-transcript-v1",
    local_attribution_share: {
      named_units: 45,
      total_local_units: 50,
      unit_share_pct: 90,
      named_input_tokens: 200_000,
      total_local_input_tokens: 250_000,
      token_share_pct: 80,
    },
    client_vs_gateway_fleet_comparison: {
      status: "unavailable",
      gateway_units: null,
      gateway_input_tokens: null,
      unit_ratio_pct: null,
      token_ratio_pct: null,
      scope_note: "No matching gateway for this source.",
    },
  },
];
const unattributed: ActivitySummary["unattributed_usage"] = [
  {
    ...codex,
    repo_key: "__local__",
    repo_match_kind: "local_no_remote",
    unit_count: 2,
    eligible_units: 2,
    priced_units: 2,
    input_tokens: 50_000,
    cached_tokens: 0,
    output_tokens: 10_000,
    estimated_usd: 0.5,
  },
  {
    ...codex,
    repo_key: "__excluded__",
    repo_match_kind: "excluded",
    unit_count: 4,
    eligible_units: 4,
    priced_units: 4,
    input_tokens: 150_000,
    cached_tokens: 0,
    output_tokens: 30_000,
    estimated_usd: 1.5,
  },
  {
    ...agy,
    repo_key: "__unattributed__",
    repo_match_kind: "unattributed",
    unit_count: 5,
    eligible_units: 5,
    priced_units: 0,
    input_tokens: 50_000,
    cached_tokens: null,
    output_tokens: null,
    estimated_usd: null,
    valuation_status: "unavailable",
  },
];
export function activityFixture(input: ActivityInput, scenario: string): ActivitySummary {
  const complete = scenario !== "stale";
  const allFeed =
    scenario === "empty"
      ? []
      : ["MERGED", "OPEN", "CLOSED"].map((state, index) => {
          const repo_key = index === 1 ? "acme/worker-api" : "octocat/demo-app";
          const pr_number = 42 - index;
          return {
            github_id: "PR_" + index,
            repo_key,
            pr_number,
            title:
              [
                "Improve keyboard navigation in the command palette",
                "Retry transient errors when refreshing inventory",
                "Remove the legacy settings panel",
              ][index] ?? "Pull request",
            state,
            is_draft: Number(index === 1),
            html_url: "https://github.com/" + repo_key + "/pull/" + pr_number,
            created_at: FIXED_NOW,
            updated_at: FIXED_NOW,
            merged_at: index === 0 ? FIXED_NOW : null,
            closed_at: index === 1 ? null : FIXED_NOW,
            author_login: index === 2 ? null : "octocat",
            author_github_id: null,
            author_is_bot: 0,
            additions: index === 2 ? null : 124 - index * 30,
            deletions: index === 2 ? null : 18,
          };
        });
  const n = allFeed.length ? 1 : 0;
  const allActionable: ActivitySummary["attention"]["actionable"] =
    n && complete
      ? [
          {
            ...open(38, "Refresh the inventory schema", "feat/inventory"),
            merge_state_status: "DIRTY",
            mergeable: "CONFLICTING",
            reasons: ["merge_conflict"],
          },
          {
            ...open(36, "Validate configuration on startup", "fix/config"),
            ci_state: "FAILURE",
            failed_checks: ["lint"],
            reasons: ["ci_failed"],
          },
          {
            ...open(32, "Document keyboard shortcuts", "docs/shortcuts", "octocat/demo-app"),
            review_decision: "CHANGES_REQUESTED",
            reasons: ["changes_requested"],
          },
          {
            ...open(30, "Improve search suggestions", "feat/search", "octocat/demo-app"),
            reasons: ["ready_to_merge"],
          },
        ]
      : [];
  const allPending = n
    ? [
        {
          ...open(41, "Retry transient errors when refreshing inventory", "fix/retries"),
          ...allFeed[1],
          is_draft: 1,
          ci_state: "PENDING",
        },
        { ...open(28, "Update release notes", "docs/release"), merge_state_status: "BLOCKED" },
      ]
    : [];
  const matches = ({ repo_key }: { repo_key: string }) => !input.repo || repo_key === input.repo;
  const feed = allFeed.filter(matches),
    actionable = allActionable.filter(matches),
    pending = allPending.filter(matches);
  const matchingFeed = feed.filter(
    (pr) =>
      !input.state ||
      (input.state === "draft" ? pr.is_draft : pr.state === input.state.toUpperCase()),
  );
  const merged = feed.some((p) => p.state === "MERGED") ? 1 : 0;
  const masked = scenario === "masked-repo";
  const valued = scenario === "repo-valuation" || masked;
  const repos: ActivitySummary["repos"] = Array.from(
    new Set(allFeed.map((p) => p.repo_key)),
    (repo_key) => {
      const demo = repo_key === "octocat/demo-app";
      const attention_count = allActionable.filter((p) => p.repo_key === repo_key).length;
      return {
        repo_key,
        full_name: repo_key,
        html_url: "https://github.com/" + repo_key,
        is_private: 0,
        usage:
          valued && demo
            ? {
                by_source: [codex, agy],
                estimated_usd: 12.5,
                valuation_status: "partial",
                missing_models: ["gemini-preview"],
              }
            : null,
        github: {
          merged_count: demo ? 1 : 0,
          opened_count: demo ? 2 : 1,
          closed_unmerged_count: demo ? 1 : 0,
          open_now_count: attention_count + (demo ? 0 : 2),
          attention_count,
          merged_additions: demo ? 124 : null,
          merged_deletions: demo ? 18 : null,
          additions_complete: true,
          latest_activity_at: FIXED_NOW,
        },
      };
    },
  );
  if (valued) {
    repos.push({
      repo_key: masked ? "masked:acme/s…p" : "alias:scratch",
      full_name: masked ? "acme/s…p" : "alias:scratch",
      html_url: null,
      is_private: masked,
      github: null,
      usage: {
        estimated_usd: 16,
        valuation_status: "complete",
        missing_models: [],
        by_source: [
          {
            ...codex,
            unit_count: 4,
            priced_units: 4,
            eligible_units: 4,
            estimated_usd: 16,
            output_tokens: 800_000,
          },
        ],
      },
    });
  }
  const values = repos.filter(matches).flatMap((row) => (row.usage ? [row.usage] : []));
  return {
    reconciliation: valued ? reconciliation : [],
    unattributed_usage: valued ? unattributed : [],
    ...input,
    attention: { actionable, pending, pending_count: pending.length },
    repos,
    generated_at: FIXED_NOW,
    range_start: "2026-11-27T00:00:00Z",
    range_end: "2026-11-27T13:00:00Z",
    bucket_attribution: "exact",
    bucket_attribution_note: null,
    sync_coverage: {
      complete,
      owners: ["octocat", "acme"].map((owner_login) => ({
        owner_login,
        owner_type: owner_login === "acme" ? "org" : "user",
        status: "active",
        last_full_sync_at: complete ? FIXED_NOW : "2026-11-26T00:00:00Z",
        last_status: "ok",
        last_error: null,
      })),
    },
    freshness: {
      github_latest_sync_at: FIXED_NOW,
      github_latest_activity_at: n ? FIXED_NOW : null,
      repo_usage_latest_bucket_at: valued ? "2026-11-27T12:00:00Z" : null,
    },
    kpis: {
      attributed_estimated_usd: values.length
        ? values.reduce(
            (total, v) => (v.estimated_usd === null ? total : total + v.estimated_usd),
            0,
          )
        : null,
      attributed_valuation_status: !values.length
        ? null
        : values.some((v) => v.valuation_status === "partial")
          ? "partial"
          : "complete",
      merged_count: merged,
      opened_count: feed.length,
      closed_unmerged_count: merged,
      open_now_count: actionable.length + pending.length,
      attention_count: actionable.length,
      active_repo_count: repos.filter(matches).length,
      merged_additions: merged ? 124 : null,
      merged_deletions: merged ? 18 : null,
      additions_complete: true,
    },
    total_count: matchingFeed.length,
    feed: matchingFeed,
  };
}
