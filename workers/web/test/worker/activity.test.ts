import { env } from "cloudflare:test";
import { beforeEach, it, expect } from "vitest";
import { seedUsageBucket } from "./seed";
import { app } from "../../src/worker/app";
beforeEach(async () => {
  await env.DB.exec(
    "DELETE FROM repo_usage_buckets; DELETE FROM usage_buckets; DELETE FROM github_pull_requests; DELETE FROM github_repositories; DELETE FROM github_installations; DELETE FROM github_configured_owners; DELETE FROM github_excluded_repos;",
  );
});
const summary = async (query = "") =>
  (await app.request(url + "?window=7d" + query, {}, env)).json();
const url = "https://bilan.example.com/api/v1/activity/summary";

it("marks optional counters partial when only one of two hours reports them", async () => {
  const key = "alias:scratch";
  const earlier = hour(-2);
  await env.DB.batch([
    bucket(key, "alias", 2, "demo", "codex", earlier),
    bucket(key, "alias", 2, "demo", "codex", hour(-1)),
    env.DB.prepare(
      "update repo_usage_buckets set cache_write_tokens=null,cache_write_counted=0 where bucket_start=?",
    ).bind(earlier),
  ]);
  expect(await summary()).toMatchObject({
    repos: [{ repo_key: key, usage: { by_source: [{ unit_count: 4, is_partial: true }] } }],
  });
});

it.each(["owner", "installation"])(
  "masks unregistered GitHub remotes with only a configured %s",
  async (config) => {
    const key = "acme/secret-app";
    const display = config === "owner" ? "acme/s…p" : "a…e/s…p";
    await env.DB.batch([
      config === "owner"
        ? env.DB.prepare("insert into github_configured_owners values('acme','org',2,?)").bind(
            hour(),
          )
        : env.DB.prepare(
            "insert into github_installations(installation_id,owner_github_id,owner_login,owner_type,updated_at) values(2,1,'acme','org',?)",
          ).bind(hour()),
      bucket(key, "remote", 4, "gpt-4.1"),
      bucket("alias:scratch", "alias", 2, "gpt-4.1"),
      bucket("git.example.com/acme/tool", "remote", 1, "gpt-4.1"),
    ]);
    const result = await summary();
    expect(JSON.stringify(result)).not.toContain(key);
    expect(result).toMatchObject({
      repos: [
        { repo_key: "alias:scratch" },
        { repo_key: "git.example.com/acme/tool" },
        { repo_key: "masked:" + display, full_name: display, html_url: null, is_private: true },
      ],
      kpis: { attributed_estimated_usd: 7 },
      unattributed_usage: [],
      reconciliation: [{ local_attribution_share: { named_units: 7, total_local_units: 7 } }],
    });
    expect(await summary("&repo=masked:" + display)).toMatchObject({
      kpis: { attributed_estimated_usd: 4 },
      reconciliation: [{ local_attribution_share: { named_units: 7, total_local_units: 7 } }],
    });
    expect(await summary("&repo=" + key)).toMatchObject({
      kpis: { attributed_estimated_usd: null },
    });
  },
);
it("orders masked collisions by display key and preserves separate valuation and fleet coverage", async () => {
  await seedUsageBucket({ bucketStart: hour(-1), unitCount: 5 });
  await env.DB.batch([
    env.DB.prepare("insert into github_configured_owners values('acme','org',2,?)").bind(hour()),
    bucket("acme/aaz", "remote", 1, "gpt-4.1"),
    bucket("acme/alpha", "remote", 2, "gpt-4.1"),
    bucket("acme/arena", "remote", 1, "missing"),
    bucket("acme/arena", "remote", 3, "gpt-4.1", "agy"),
    env.DB.prepare(
      "update repo_usage_buckets set reasoning_counted=0,reasoning_tokens=null where model='missing'",
    ),
  ]);
  expect(await summary("&repo=masked:acme/a…a")).toMatchObject({
    repos: [
      {
        repo_key: "masked:acme/a…a",
        usage: {
          estimated_usd: 5,
          valuation_status: "partial",
          missing_models: ["missing"],
          by_source: [
            { source: "agy", unit_count: 3, estimated_usd: 3 },
            { source: "codex", unit_count: 3, priced_units: 2, is_partial: true, estimated_usd: 2 },
          ],
        },
      },
      { repo_key: "masked:acme/a…z" },
    ],
    kpis: { attributed_estimated_usd: 5 },
    reconciliation: [
      { source: "agy", local_attribution_share: { named_units: 3, total_local_units: 3 } },
      {
        source: "codex",
        local_attribution_share: { named_units: 4, total_local_units: 4 },
        client_vs_gateway_fleet_comparison: { gateway_units: 5 },
      },
    ],
  });
});
it("masks short and Unicode segments by code point outside configured owners", async () => {
  await env.DB.batch([
    env.DB.prepare("insert into github_configured_owners values('acme','org',2,?)").bind(hour()),
    ...["x", "ai", "abc", "🌙a", "secret-app"].map((name) => bucket("other/" + name)),
  ]);
  const result = await summary();
  for (const name of ["…", "a…", "a…c", "🌙…", "s…p"]) {
    expect(result).toMatchObject({
      repos: expect.arrayContaining([expect.objectContaining({ repo_key: "masked:o…r/" + name })]),
    });
  }
});
it("redacts known private keys after GitHub configuration is removed", async () => {
  await seedOpen();
  await env.DB.exec(
    "update github_repositories set is_private=1; delete from github_installations; delete from github_configured_owners",
  );
  await env.DB.batch([bucket("acme/worker-api"), bucket("octocat/demo-app")]);
  expect(await summary()).toMatchObject({
    repos: [{ repo_key: "octocat/demo-app" }],
    unattributed_usage: [{ repo_key: "__excluded__", unit_count: 2 }],
  });
});

it("keeps configured and purged repositories excluded alongside host exclusions", async () => {
  await env.DB.batch([
    env.DB.prepare("insert into github_configured_owners values('acme','org',2,?)").bind(hour()),
    env.DB.prepare(
      "insert into github_excluded_repos values('acme/hidden','config_excluded',?),('acme/gone','revoked',?)",
    ).bind(hour(), hour()),
    bucket("acme/hidden"),
    bucket("acme/gone"),
    bucket("__excluded__", "excluded", 1),
  ]);
  expect(await summary()).toMatchObject({
    repos: [],
    unattributed_usage: [{ repo_key: "__excluded__", unit_count: 5 }],
    reconciliation: [{ local_attribution_share: { named_units: 0, total_local_units: 5 } }],
  });
});
it("keeps usage on a recreated repository only while the replacement is visible", async () => {
  await seedOpen();
  await env.DB.batch([
    env.DB.prepare("insert into github_excluded_repos values('acme/worker-api','revoked',?)").bind(
      hour(),
    ),
    bucket("acme/worker-api"),
    env.DB
      .prepare(`insert into github_repositories(repo_github_id,installation_id,repo_key,full_name,owner,name,html_url,updated_at,is_private,is_accessible)
 select 1,installation_id,repo_key,full_name,owner,name,html_url,updated_at,1,0 from github_repositories where repo_github_id=3`),
  ]);
  expect(await summary()).toMatchObject({
    repos: [{ repo_key: "acme/worker-api", usage: { by_source: [{ unit_count: 2 }] } }],
    unattributed_usage: [],
  });
  await env.DB.exec("update github_installations set status='removed'");
  expect(await summary()).toMatchObject({
    repos: [],
    unattributed_usage: [{ repo_key: "__excluded__", unit_count: 2 }],
  });
});

it("allows up to one hour of clock skew for freshness without extending the report window", async () => {
  const next = hour(1);
  await env.DB.batch([
    bucket("alias:next", "alias", 1, "demo", "codex", next),
    bucket("alias:future", "alias", 1, "demo", "codex", hour(3)),
  ]);
  expect(await summary()).toMatchObject({
    freshness: { repo_usage_latest_bucket_at: next },
    repos: [],
  });
});

it("keeps complete Codex and AGY usage when optional counters are uncollected", async () => {
  await env.DB.batch([
    bucket("acme/worker-api"),
    bucket("acme/worker-api", "remote", 2, "demo", "agy"),
  ]);
  await env.DB.exec(
    "update repo_usage_buckets set cache_write_tokens=null,cache_write_counted=0,uncached_tokens=null,uncached_counted=0,reasoning_tokens=null,reasoning_counted=0",
  );
  expect(await summary()).toMatchObject({
    repos: [
      {
        usage: {
          by_source: [
            { source: "agy", is_partial: false },
            { source: "codex", is_partial: false },
          ],
        },
      },
    ],
  });
});

it("marks incomplete counter coverage even with fully reported input and output", async () => {
  await bucket("alias:partial", "alias").run();
  await env.DB.exec("update repo_usage_buckets set cache_write_counted=1, cache_write_tokens=10");
  expect(await summary()).toMatchObject({
    repos: [{ usage: { by_source: [{ is_partial: true, input_tokens: 1_000_000 }] } }],
  });
});

it("separates local share from uncapped fleet ratios and withholds incomplete inputs", async () => {
  await env.DB.batch([
    bucket("alias:scratch", "alias", 3),
    bucket("__local__", "local_no_remote"),
    bucket("__unattributed__", "unattributed", 1, "demo", "agy"),
  ]);
  await seedUsageBucket({ bucketStart: hour(), unitCount: 0 });
  expect(await summary()).toMatchObject({
    reconciliation: [
      {
        source: "agy",
        client_vs_gateway_fleet_comparison: { status: "unavailable", unit_ratio_pct: null },
      },
      {
        source: "codex",
        client_vs_gateway_fleet_comparison: {
          status: "unavailable",
          unit_ratio_pct: null,
          token_ratio_pct: null,
        },
      },
    ],
  });
  await seedUsageBucket({
    bucketStart: hour(-1),
    unitCount: 4,
    inputTokens: 1_000_000,
    inputCounted: 4,
  });
  await seedUsageBucket({ bucketStart: hour(-2), unitCount: 20, accountingBasis: "other" });
  expect(await summary("&repo=alias:scratch")).toMatchObject({
    reconciliation: [
      {
        source: "agy",
        local_attribution_share: { named_units: 0, total_local_units: 1 },
        client_vs_gateway_fleet_comparison: { status: "unavailable" },
      },
      {
        source: "codex",
        local_attribution_share: {
          named_units: 3,
          total_local_units: 5,
          named_input_tokens: 1_500_000,
          total_local_input_tokens: 2_500_000,
          unit_share_pct: 60,
          token_share_pct: 60,
        },
        client_vs_gateway_fleet_comparison: {
          status: "ok",
          gateway_units: 4,
          gateway_input_tokens: 1_000_000,
          unit_ratio_pct: 125,
          token_ratio_pct: 250,
          scope_note: expect.stringContaining("debitmetre-audit-v1"),
        },
      },
    ],
  });
  await env.DB.exec("update usage_buckets set input_counted=1 where unit_count=4");
  expect(await summary()).toMatchObject({
    reconciliation: [
      {},
      { client_vs_gateway_fleet_comparison: { gateway_input_tokens: null, token_ratio_pct: null } },
    ],
  });
  await env.DB.exec(
    "update usage_buckets set input_counted=4 where unit_count=4; update repo_usage_buckets set input_counted=0,input_tokens=null,coverage_gaps=1 where repo_key='__local__'",
  );
  expect(await summary()).toMatchObject({
    unattributed_usage: [{ repo_key: "__local__", input_tokens: null, is_partial: true }, {}],
    reconciliation: [
      {},
      {
        local_attribution_share: { total_local_input_tokens: null, token_share_pct: null },
        client_vs_gateway_fleet_comparison: { token_ratio_pct: null },
      },
    ],
  });
});

it("values aliases by hour and rolls up only USD across Codex responses and Antigravity steps", async () => {
  const key = "acme/worker-api";
  await env.DB.batch([
    env.DB.prepare("insert into model_rate_aliases values('openai','gpt-demo','gpt-example')"),
    ...[2, 4].map((price, index) =>
      env.DB.prepare(
        "insert into model_rates values('openai','gpt-example',?,'manual',?,1,null,null,?)",
      ).bind(hour(index - 2), price, hour()),
    ),
    bucket(key, "remote", 2, "gpt-demo", "codex", hour(-2)),
    bucket(key, "remote", 2, "gpt-demo"),
    bucket(key, "remote", 3, "gpt-demo", "agy"),
    bucket(key, "remote", 1, "missing", "agy"),
    bucket("alias:scratch", "alias", 1, "missing"),
    bucket("alias:auto", "alias", 1, "codex-auto-review"),
  ]);
  const result = await summary();
  expect(result).toMatchObject({
    kpis: { attributed_estimated_usd: 12, attributed_valuation_status: "partial" },
    repos: [
      {
        repo_key: key,
        usage: {
          estimated_usd: 12,
          valuation_status: "partial",
          missing_models: ["missing"],
          by_source: [
            {
              source: "agy",
              accounting_basis: "agy-transcript-v1",
              unit_kind: "step",
              unit_count: 4,
              priced_units: 3,
              eligible_units: 4,
              estimated_usd: 6,
              valuation_status: "partial",
              top_models: ["gpt-demo", "missing"],
            },
            {
              source: "codex",
              accounting_basis: "codex-rollout-v1",
              unit_kind: "response",
              unit_count: 4,
              priced_units: 4,
              eligible_units: 4,
              estimated_usd: 6,
              valuation_status: "complete",
              input_tokens: 2_000_000,
              output_tokens: 0,
              cached_tokens: 0,
              is_partial: false,
            },
          ],
        },
      },
      {
        usage: {
          estimated_usd: 0,
          valuation_status: "complete",
          by_source: [{ priced_units: 0, eligible_units: 0 }],
        },
      },
      { usage: { estimated_usd: null, valuation_status: "unavailable" } },
    ],
  });
  expect(result).not.toHaveProperty("repos.0.usage.priced_units");
  expect(result).not.toHaveProperty("repos.0.usage.unit_count");
  expect(await summary("&repo=alias:scratch")).toMatchObject({
    kpis: { attributed_estimated_usd: null, attributed_valuation_status: "unavailable" },
  });
});

it("redacts private usage before grouping, including on a filtered request", async () => {
  await seedOpen();
  await env.DB.batch([
    bucket("acme/worker-api"),
    bucket("__excluded__", "excluded", 3),
    env.DB.prepare("update github_repositories set is_private=1"),
  ]);
  for (const update of [
    "update github_repositories set is_excluded=1",
    "update github_repositories set is_excluded=0,is_accessible=0",
    "update github_installations set status='suspended'; update github_repositories set is_accessible=1",
  ]) {
    await env.DB.exec(update);
    const result = await summary("&repo=acme/worker-api");
    expect(JSON.stringify(result)).not.toContain("worker-api");
    expect(result).toMatchObject({
      repos: [],
      unattributed_usage: [
        { repo_key: "__excluded__", repo_match_kind: "excluded", source: "codex", unit_count: 5 },
      ],
    });
  }
});

const hour = (offset = 0) =>
  new Date(Date.now() + offset * 3_600_000).toISOString().slice(0, 13) + ":00:00Z";
function bucket(
  key: string,
  kind = "remote",
  units = 2,
  model = "demo",
  source = "codex",
  at = hour(-1),
) {
  return env.DB.prepare(`insert into repo_usage_buckets(producer_id,actor_kind,source,accounting_basis,unit_kind,repo_key,repo_match_kind,unit_count,model,bucket_start,input_tokens,input_counted,cached_tokens,cached_counted,output_tokens,output_counted,uncached_tokens,uncached_counted,cache_write_tokens,cache_write_counted,reasoning_tokens,reasoning_counted,updated_at)
 values('machine-a','machine',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    source,
    source === "agy" ? "agy-transcript-v1" : "codex-rollout-v1",
    source === "agy" ? "step" : "response",
    key,
    kind,
    units,
    model,
    at,
    units * 500_000,
    units,
    0,
    units,
    0,
    units,
    units * 500_000,
    units,
    0,
    units,
    0,
    units,
    at,
  );
}
it("joins named usage to active repos and ignores tombstones and future buckets", async () => {
  await seedOpen();
  const at = hour(-1);
  await env.DB.batch([
    bucket("acme/worker-api"),
    bucket("alias:scratch", "alias"),
    bucket("git.example.com/acme/tool"),
    bucket("acme/empty", "remote", 0, "demo", "codex", hour()),
    bucket("acme/future", "remote", 1, "demo", "codex", hour(3)),
  ]);
  expect(await summary()).toMatchObject({
    freshness: { repo_usage_latest_bucket_at: at },
    repos: [
      {
        repo_key: "acme/worker-api",
        github: { open_now_count: 13 },
        usage: { by_source: [{ unit_count: 2 }] },
      },
      { repo_key: "alias:scratch", github: null, html_url: null, is_private: false },
      {
        full_name: "git.example.com/acme/tool",
        github: null,
        usage: { by_source: [{ source: "codex" }] },
      },
    ],
  });
});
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
        at = new Date(Date.now() - (14 - n) * 60_000).toISOString().slice(0, 19) + "Z";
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
it("keeps old open PRs out of the new feed and attention even after a fresh update", async () => {
  await seedOpen();
  await env.DB.batch([
    env.DB.prepare(
      "update github_pull_requests set created_at='2020-01-01T00:00:00Z', updated_at=? where pr_number in (2,3)",
    ).bind(hour()),
    env.DB.prepare("update github_pull_requests set updated_at=? where pr_number=1").bind(
      new Date().toISOString(),
    ),
  ]);
  expect(await summary()).toMatchObject({
    total_count: 11,
    feed: [13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 1].map((pr_number) => ({ pr_number })),
    kpis: { attention_count: 4, open_now_count: 11 },
    attention: { pending_count: 7 },
    repos: [{ github: { attention_count: 4, open_now_count: 11 } }],
  });
});
it("filters new PRs by state before limiting the feed without changing the period totals", async () => {
  await seedOpen();
  await env.DB.prepare(`with recursive n(x) as (values (20) union all select x+1 from n where x<119)
    insert into github_pull_requests(github_id,repo_github_id,repo_key,pr_number,title,html_url,state,created_at,updated_at,synced_at)
    select 'pr'||x,3,'acme/worker-api',x,'Example','https://github.com/acme/worker-api/pull/'||x,'CLOSED',?1,?1,?1 from n`)
    .bind(new Date().toISOString())
    .run();
  expect(await summary("&state=draft")).toMatchObject({
    total_count: 1,
    kpis: { opened_count: 113 },
    feed: [{ pr_number: 10, is_draft: 1 }],
  });
  expect(await summary("&state=open")).toMatchObject({ total_count: 13 });
  expect(await summary("&state=merged")).toMatchObject({ total_count: 0, feed: [] });
  expect((await app.request(url + "?state=other", {}, env)).status).toBe(400);
});
it("prioritizes new open PRs and rejects stale CI after a force push", async () => {
  await seedOpen();
  expect(await summary()).toMatchObject({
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
    total_count: 13,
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
        github: { open_now_count: 13, attention_count: 5, opened_count: 13 },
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

it("omits unconfigured activity and only counts attention for PRs opened today", async () => {
  expect(await overview()).toMatchObject({ activity_today: null });
  await seedOpen();
  const midnight = new Date().toISOString().slice(0, 10) + "T00:00:00Z";
  await env.DB.prepare(
    "update github_pull_requests set created_at=case when pr_number=1 then ? else '2020-01-01T00:00:00Z' end",
  )
    .bind(midnight)
    .run();
  expect(await overview()).toMatchObject({
    activity_today: {
      merged_today: 0,
      opened_today: 1,
      attention_count: 1,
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
