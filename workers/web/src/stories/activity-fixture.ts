import type { ActivityInput } from "../query/dashboard";
import type { ActivitySummary } from "../worker/activity";
import { FIXED_NOW } from "./fixtures";
export function activityFixture(input: ActivityInput, scenario: string): ActivitySummary {
  const complete = scenario !== "stale";
  const feed =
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
  const n = feed.length ? 1 : 0;
  return {
    ...input,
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
      merged_count: n,
      opened_count: feed.length,
      closed_unmerged_count: n,
      open_now_count: n,
      active_repo_count: n * 2,
      merged_additions: n ? 124 : null,
      merged_deletions: n ? 18 : null,
      additions_complete: true,
    },
    total_count: feed.length,
    feed,
  };
}
