import { env } from "cloudflare:test";
import { beforeEach, it, expect } from "vitest";
import { app } from "../../src/worker/app";
beforeEach(async () => {
  await env.DB.exec(
    "DELETE FROM github_pull_requests; DELETE FROM github_repositories; DELETE FROM github_installations; DELETE FROM github_configured_owners;",
  );
});
const summary = async (query = "") =>
  (await app.request(url + "?window=7d" + query, {}, env)).json();
const url = "https://bilan.example.com/api/v1/activity/summary";
it("reports uninstalled owners as incomplete via a read-only API with no GitHub bindings", async () => {
  expect(Object.keys(env).filter((k) => k.startsWith("GITHUB_"))).toEqual([]);
  expect((await app.request(url, { method: "POST" }, env)).status).toBe(404);
  await env.DB.prepare("insert into github_configured_owners values('acme','org',2,?)")
    .bind(new Date().toISOString())
    .run();
  const res = await app.request(url, {}, env);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toMatchObject({
    window: "today",
    timezone: "Asia/Shanghai",
    sync_coverage: { complete: false, owners: [{ owner_login: "acme", status: "not_installed" }] },
    feed: [],
  });
});
it("counts opening and merging once each, preserves unavailable diff and hides revoked PRs", async () => {
  const now = new Date().toISOString().slice(0, 19) + "Z";
  await env.DB.batch([
    env.DB.prepare("insert or replace into github_configured_owners values('acme','org',2,?)").bind(
      now,
    ),
    env.DB.prepare(
      "insert into github_installations(installation_id,owner_github_id,owner_login,owner_type,updated_at,last_full_sync_at,last_status) values(2,1,'acme','org',?,?,'ok')",
    ).bind(now, now),
    env.DB.prepare(
      "insert into github_repositories(repo_github_id,installation_id,repo_key,full_name,owner,name,html_url,updated_at) values(3,2,'acme/worker-api','Acme/worker-api','acme','worker-api','https://github.com/acme/worker-api',?)",
    ).bind(now),
    env.DB.prepare(
      "insert into github_pull_requests(github_id,repo_github_id,repo_key,pr_number,title,html_url,state,created_at,merged_at,closed_at,updated_at,synced_at) values('pr',3,'acme/worker-api',7,'Demo','https://github.com/acme/worker-api/pull/7','MERGED',?,?,?,?,?)",
    ).bind(now, now, now, now, now),
  ]);

  expect(await summary()).toMatchObject({
    sync_coverage: { complete: true },
    total_count: 1,
    kpis: {
      merged_count: 1,
      opened_count: 1,
      closed_unmerged_count: 0,
      active_repo_count: 1,
      merged_additions: null,
      additions_complete: false,
    },
    feed: [{ author_login: null, additions: null, pr_number: 7 }],
  });
  expect(await summary("&repo=octocat/demo-app")).toMatchObject({ feed: [] });
  await env.DB.prepare("update github_installations set status='suspended'").run();
  expect(await summary()).toMatchObject({ sync_coverage: { complete: false }, feed: [] });
});

async function seedOpen() {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("insert or replace into github_configured_owners values('acme','org',2,?)").bind(
      now,
    ),
    env.DB.prepare(
      "insert into github_installations(installation_id,owner_github_id,owner_login,owner_type,updated_at,last_full_sync_at,last_status) values(2,1,'acme','org',?,?,'ok')",
    ).bind(now, now),
    env.DB.prepare(
      "insert into github_repositories(repo_github_id,installation_id,repo_key,full_name,owner,name,html_url,updated_at) values(3,2,'acme/worker-api','Acme/worker-api','acme','worker-api','https://github.com/acme/worker-api',?)",
    ).bind(now),
    ...[
      ["CLEAN", "SUCCESS", "current", "APPROVED", 0],
      ["DIRTY", "FAILURE", "current", "CHANGES_REQUESTED", 0],
      ["CLEAN", "SUCCESS", "old", "APPROVED", 0],
      ["CLEAN", "ERROR", "old", "APPROVED", 0],
      ["BLOCKED", "SUCCESS"],
      ["BEHIND", "SUCCESS"],
      ["UNKNOWN", "SUCCESS"],
      ["UNSTABLE", "SUCCESS"],
      ["CLEAN", "PENDING"],
      ["CLEAN", "SUCCESS", "current", "APPROVED", 1],
      ["CLEAN", "NONE", "current", null],
      ["CLEAN", "ERROR"],
      ["CLEAN", "SUCCESS", "current", "CHANGES_REQUESTED"],
    ].map(([status, ci, sha = "current", review = "APPROVED", draft = 0], index) => {
      const n = index + 1,
        at = "2020-01-" + String(n).padStart(2, "0") + "T00:00:00Z";
      return env.DB.prepare(
        `insert into github_pull_requests(github_id,repo_github_id,repo_key,pr_number,title,html_url,state,created_at,updated_at,synced_at,mergeable,merge_state_status,ci_state,head_sha,ci_head_sha,review_decision,is_draft,failed_checks_json) values(?,3,'acme/worker-api',?,'Demo',?,'OPEN',?,?,?,'MERGEABLE',?,?,'current',?,?,?,'["lint"]')`,
      ).bind(
        "pr" + n,
        n,
        "https://github.com/acme/worker-api/pull/" + n,
        at,
        at,
        now,
        status,
        ci,
        sha,
        review,
        draft,
      );
    }),
  ]);
}
it("prioritizes live open PRs outside the window and rejects stale CI after a force push", async () => {
  await seedOpen();
  expect(await summary()).toMatchObject({
    feed: [],
    kpis: { attention_count: 5 },
    attention: {
      actionable: [
        {
          pr_number: 2,
          reasons: ["merge_conflict", "ci_failed", "changes_requested"],
          failed_checks: ["lint"],
        },
        { pr_number: 12, reasons: ["ci_failed"] },
        { pr_number: 13, reasons: ["changes_requested"] },
        { pr_number: 11, reasons: ["ready_to_merge"] },
        { pr_number: 1, reasons: ["ready_to_merge"] },
      ],
      pending_count: 8,
      pending: [10, 9, 8, 7, 6, 5, 4, 3].map((pr_number) => ({ pr_number, reasons: [] })),
    },
  });
});
it("keeps the ranked repository report when switching the live queue and feed to another repo", async () => {
  await seedOpen();
  const now = new Date().toISOString().slice(0, 19) + "Z";
  await env.DB.batch([
    env.DB.prepare(
      "insert into github_repositories(repo_github_id,installation_id,repo_key,full_name,owner,name,html_url,updated_at) values(4,2,'acme/cli-tool','Acme/cli-tool','acme','cli-tool','https://github.com/acme/cli-tool',?)",
    ).bind(now),
    ...[1, 2].map((n) =>
      env.DB.prepare(
        "insert into github_pull_requests(github_id,repo_github_id,repo_key,pr_number,title,html_url,state,created_at,merged_at,updated_at,synced_at,additions,deletions) values(?,4,'acme/cli-tool',?,'Demo','https://github.com/acme/cli-tool','MERGED',?,?,?,?,?,?)",
      ).bind("cli" + n, n, now, now, now, now, n === 1 ? 4 : null, n === 1 ? null : 2),
    ),
  ]);
  expect(await summary("&repo=acme/worker-api")).toMatchObject({
    feed: [],
    kpis: { merged_count: 0, attention_count: 5 },
    repos: [
      {
        repo_key: "acme/cli-tool",
        usage: null,
        github: {
          merged_count: 2,
          merged_additions: null,
          merged_deletions: null,
          additions_complete: false,
          latest_activity_at: now,
        },
      },
      {
        repo_key: "acme/worker-api",
        github: { open_now_count: 13, attention_count: 5, opened_count: 0 },
      },
    ],
  });
  expect(await summary("&repo=acme/cli-tool")).toMatchObject({
    total_count: 2,
    kpis: { attention_count: 0 },
    attention: { actionable: [], pending: [] },
  });
});
const overview = async (tz = "UTC") =>
  (await app.request("https://bilan.example.com/api/v1/overview?tz=" + tz, {}, env)).json();

it("omits unconfigured activity from overview and distinguishes today's PRs from live attention", async () => {
  expect(await overview()).toMatchObject({ activity_today: null });
  await seedOpen();
  const midnight = new Date().toISOString().slice(0, 10) + "T00:00:00Z";
  await env.DB.prepare("update github_pull_requests set created_at=? where pr_number=1")
    .bind(midnight)
    .run();
  expect(await overview()).toMatchObject({
    activity_today: {
      merged_today: 0,
      opened_today: 1,
      attention_count: 5,
      active_repos_today: 1,
      coverage_complete: true,
      synced_at: expect.any(String),
    },
  });
  await env.DB.prepare(
    "update github_installations set last_full_sync_at='2020-01-01T00:00:00Z'",
  ).run();
  expect(await overview()).toMatchObject({ activity_today: { coverage_complete: false } });
  await env.DB.prepare("delete from github_configured_owners").run();
  expect(await overview()).toMatchObject({
    activity_today: { coverage_complete: false, attention_count: 0 },
  });
});
