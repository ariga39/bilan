import { env } from "cloudflare:test";
import { it, expect } from "vitest";
import { app } from "../../src/worker/app";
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
