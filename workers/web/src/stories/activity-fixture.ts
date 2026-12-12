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
  const merged = feed.some((p) => p.state === "MERGED") ? 1 : 0;
  const repos = Array.from(new Set(allFeed.map((p) => p.repo_key)), (repo_key) => {
    const demo = repo_key === "octocat/demo-app";
    const attention_count = allActionable.filter((p) => p.repo_key === repo_key).length;
    return {
      repo_key,
      full_name: repo_key,
      html_url: "https://github.com/" + repo_key,
      is_private: 0,
      usage: null,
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
  });
  return {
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
      repo_usage_latest_bucket_at: null,
    },
    kpis: {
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
    total_count: feed.length,
    feed,
  };
}
