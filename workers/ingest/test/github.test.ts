import { env, createExecutionContext, createScheduledController } from "cloudflare:test";
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import worker from "../src/index";
beforeEach(async () => {
  await env.DB.batch(
    [
      "github_installations",
      "github_repositories",
      "github_pull_requests",
      "github_pending_refreshes",
      "github_webhook_deliveries",
      "sync_cursors",
      "github_excluded_repos",
      "github_configured_owners",
    ]
      .map((t) => env.DB.prepare("delete from " + t))
      .concat(env.DB.prepare("delete from sqlite_sequence where name='github_webhook_deliveries'")),
  );
});
const exclusionReason = (key: string) =>
  env.DB.prepare("select reason from github_excluded_repos where repo_key=?")
    .bind(key)
    .first("reason");
const row = () => env.DB.prepare("select * from github_pull_requests").first();
const count = () =>
  env.DB.prepare("select count(*) as n from github_pull_requests where state='OPEN'").first("n");
const account = { login: "Acme", type: "Organization", id: 1 };
const installation = { account, id: 2 };
const repository = { owner: account, id: 3, full_name: "Acme/worker-api", private: true };
const bindings = {
  DB: env.DB,
  GITHUB_WEBHOOK_SECRET: "synthetic",
  GITHUB_SYNC_CONFIG_JSON: JSON.stringify({
    allowed_owners: [{ login: "acme", type: "org", installation_id: 2 }],
    include_private: true,
  }),
};
async function post<T>(event: string, data: T, delivery: string = crypto.randomUUID()) {
  const body =
    typeof data === "string" ? data : JSON.stringify({ installation, repository, ...data });
  const encode = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encode.encode("synthetic"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encode.encode(body));
  return worker.fetch(
    new Request("https://bilan.example.com/api/v1/webhooks/github", {
      method: "POST",
      headers: {
        "x-github-event": event,
        "x-github-delivery": delivery,
        "x-hub-signature-256":
          "sha256=" +
          Array.from(new Uint8Array(sig), (x) => x.toString(16).padStart(2, "0")).join(""),
      },
      body: typeof data === "string" ? body + "!" : body,
    }),
    bindings,
    createExecutionContext(),
  );
}
it("bounds and authenticates bytes before parsing", async () => {
  expect((await post("ping", "{")).status).toBe(401);
  expect((await post("ping", " ".repeat(1_048_576))).status).toBe(413);
  expect((await post("ping", {})).status).toBe(200);
});
it("rejects unknown installations and owners, ignores noise, durably coalesces retries and deduplicates deliveries", async () => {
  const pr = { action: "opened", number: 7 };
  expect((await post("pull_request", { ...pr, installation: { id: 8 } })).status).toBe(403);
  expect(
    (
      await post("pull_request", {
        ...pr,
        repository: { ...repository, owner: { ...account, login: "another" } },
      })
    ).status,
  ).toBe(403);
  expect((await post("pull_request", { ...pr, action: "assigned" })).status).toBe(202);
  expect((await post("pull_request", pr, "first")).status).toBe(200);
  expect(await (await post("pull_request", pr, "first")).json()).toEqual({ status: "duplicate" });
  await post("pull_request_review", { action: "submitted", pull_request: { number: 7 } });
  expect(
    await env.DB.prepare("select pr_number,sync_revision from github_pending_refreshes")
      .all()
      .then((x) => x.results),
  ).toEqual([{ pr_number: 7, sync_revision: 2 }]);
  await post("installation", { action: "suspend", repository: undefined });
  expect(await env.DB.prepare("select * from github_pending_refreshes").first()).toBeNull();
});
const timestamp = "2026-12-01T12:00:00Z";
const node = {
  id: "PR_7",
  number: 7,
  title: "Example",
  url: "https://github.com/acme/worker-api/pull/7",
  repository: { databaseId: 3, nameWithOwner: "Acme/worker-api", isPrivate: true },
  author: null,
  state: "OPEN",
  createdAt: timestamp,
  updatedAt: timestamp,
  headRefOid: "abc",
  mergeable: "MERGEABLE",
  commits: {
    nodes: [
      {
        commit: {
          oid: "abc",
          statusCheckRollup: { state: "SUCCESS", contexts: { totalCount: 1 } },
        },
      },
    ],
  },
};
async function appKey() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  if (!("privateKey" in pair)) {
    throw Error("Expected pair");
  }
  const bytes = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  if (!("byteLength" in bytes)) {
    throw Error("Expected key bytes");
  }
  Object.assign(bindings, {
    GITHUB_APP_ID: "42",
    GITHUB_APP_PRIVATE_KEY: btoa(String.fromCharCode(...new Uint8Array(bytes))),
  });
}
afterEach(() => vi.unstubAllGlobals());
it("hydrates nullable metadata, invalidates matching reruns and recovers via empty suite SHA fallback", async () => {
  await appKey();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
    url.endsWith("access_tokens") &&
    new Headers(init.headers).get("authorization")?.startsWith("Bearer ey")
      ? Response.json({ token: "temporary" })
      : Response.json({ data: { repository: { pullRequest: node } } }),
  );
  await post("pull_request", { action: "opened", number: 7 });

  expect(await row()).toMatchObject({
    author_login: null,
    additions: null,
    deletions: null,
    ci_state: "SUCCESS",
  });
  const check_suite = { head_sha: "abc", pull_requests: [] };
  await post("check_suite", { action: "rerequested", check_suite });
  expect(await row()).toMatchObject({ ci_state: "PENDING" });
  await post("check_suite", { action: "completed", check_suite });
  expect(await row()).toMatchObject({ ci_state: "SUCCESS" });
  await post("status", { state: "pending", sha: "abc" });
  expect(await row()).toMatchObject({ ci_state: "PENDING" });
});
const cron = () =>
  worker.scheduled(
    createScheduledController({ cron: "*/30 * * * *", scheduledTime: new Date() }),
    bindings,
    createExecutionContext(),
  );
type Variables = { query: string; ids: Array<string>; number: number; cursor?: string };
const empty = { data: { search: { issueCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } } };
function upstream<T>(
  graph: (v: Variables) => T,
  inventory: () => Response = () => Response.json({ repositories: [repository], total_count: 1 }),
) {
  vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
    const request = new Request(input, init);
    const { url } = request;
    if (url.includes("/app/installations?")) {
      return Response.json([installation]);
    }
    if (url.includes("/installation/repositories")) {
      return inventory();
    }
    if (url.endsWith("access_tokens")) {
      return Response.json({ token: "temporary" });
    }
    return Response.json(await graph((await request.json<{ variables: Variables }>()).variables));
  });
}
it.each(["MERGED", "CLOSED", "OPEN"])(
  "only waits for unknown mergeability while the PR is open (%s)",
  async (state) => {
    await appKey();
    const prNode = { ...node, state, mergeable: "UNKNOWN" };
    upstream((v) => (v.number ? { data: { repository: { pullRequest: prNode } } } : empty));
    await post("pull_request", { action: state === "OPEN" ? "opened" : "closed", number: 7 });
    await cron();
    expect(await row()).toMatchObject({ state });
    expect(
      await env.DB.prepare("select last_status from github_installations").first("last_status"),
    ).toBe(state === "OPEN" ? "in_progress" : "ok");
  },
);
it("keeps a closed private PR through inventory page failure, purges it after confirmed removal", async () => {
  await appKey();
  upstream(() => ({ data: { repository: { pullRequest: { ...node, state: "CLOSED" } } } }));
  await post("pull_request", { action: "closed", number: 7 });
  let page = 0;
  upstream(
    () => empty,
    () =>
      ++page === 1
        ? Response.json(
            { repositories: [], total_count: 1 },
            {
              headers: {
                Link: '<https://api.github.com/installation/repositories?page=2>; rel="next"',
              },
            },
          )
        : new Response(null, { status: 503 }),
  );
  await cron();
  expect(
    await env.DB.prepare("select last_status from github_installations").first("last_status"),
  ).toBe("error");
  expect(
    await env.DB.prepare("select is_accessible from github_repositories").first("is_accessible"),
  ).toBe(1);
  upstream(
    () => empty,
    () => Response.json({ repositories: [], total_count: 0 }),
  );
  await cron();
  expect(await env.DB.prepare("select * from github_pull_requests").first()).toBeNull();
  expect(await env.DB.prepare("select * from github_repositories").first()).toBeNull();
  expect(await exclusionReason("acme/worker-api")).toBe("revoked");
  await post("installation_repositories", {
    action: "added",
    repositories_added: [{ ...repository, id: 4 }],
  });
  expect(await exclusionReason("acme/worker-api")).toBeNull();
});
it("delayed Cron hydration cannot overwrite a later pending status or dequeue its work", async () => {
  await appKey();
  upstream(() => ({ data: { repository: { pullRequest: node } } }));
  await post("pull_request", { action: "opened", number: 7 });
  await post("status", { state: "pending", sha: "abc" });
  upstream(async (v) => {
    if (!v.number) {
      return empty;
    }
    await post("status", { state: "pending", sha: "abc" });
    return { data: { repository: { pullRequest: { ...node, title: "Obsolete" } } } };
  });
  await cron();
  expect(await env.DB.prepare("select * from github_pull_requests").first()).toMatchObject({
    title: "Example",
    sync_revision: 3,
    ci_state: "PENDING",
  });
  expect(await env.DB.prepare("select * from github_pending_refreshes").first()).toMatchObject({
    sync_revision: 3,
  });
});
it("limits open and updated PR searches to public repositories when private sync is disabled", async () => {
  await appKey();
  const original = bindings.GITHUB_SYNC_CONFIG_JSON;
  try {
    bindings.GITHUB_SYNC_CONFIG_JSON = JSON.stringify({
      allowed_owners: [{ login: "acme", type: "org", installation_id: 2 }],
      include_private: false,
    });
    const searches: Array<string> = [];
    upstream((v) => {
      searches.push(v.query);
      return empty;
    });
    await cron();
    expect(searches).toContainEqual(expect.stringContaining("is:open"));
    expect(searches).toContainEqual(expect.stringContaining("updated:"));
    for (const query of searches) {
      expect(query.split(" ")).toContain("is:public");
    }
  } finally {
    bindings.GITHUB_SYNC_CONFIG_JSON = original;
  }
});
it("finishes a normal sweep of 140 open PRs and recent changes in one tick", async () => {
  await appKey();
  upstream((v) => {
    if (!v.query.includes("is:open")) {
      return {
        data: {
          search: { ...empty.data.search, issueCount: 1, nodes: [{ ...pr(141), state: "CLOSED" }] },
        },
      };
    }
    const index = Number(v.cursor ?? 0);
    const nodes = Array.from({ length: 20 }, (_, offset) => pr(20 * index + offset + 1));
    const pageInfo = { hasNextPage: index < 6, endCursor: String(index + 1) };
    return { data: { search: { issueCount: 140, nodes, pageInfo } } };
  });
  await cron();
  expect(await count()).toBe(140);
  expect(
    await env.DB.prepare("select last_status from github_installations").first("last_status"),
  ).toBe("ok");
});
it("resumes oversized windows and stops at a one-second tie without advancing coverage", async () => {
  await appKey();
  const widths: Array<number> = [];
  upstream((v) => {
    if (!v.query?.includes("updated:")) {
      return empty;
    }
    const [start = "", end = ""] = (v.query.split("updated:")[1] ?? "").split("..");
    widths.push(Date.parse(end) - Date.parse(start));
    return { data: { search: { ...empty.data.search, issueCount: 1001 } } };
  });
  for (let tick = 0; tick < 8 && !widths.includes(1000); tick++) {
    await cron();
  }
  expect(widths[0]).toBe(30 * 86_400_000);
  expect(widths[1]).toBe(15 * 86_400_000);
  expect(Math.min(...widths)).toBe(1000);
  expect(await env.DB.prepare("select * from sync_cursors").first()).toMatchObject({
    completed_watermark: null,
    in_progress_json: expect.any(String),
  });
  expect(
    await env.DB.prepare("select last_status from github_installations").first("last_status"),
  ).toBe("error");
});
it("keeps stale opens on partial GraphQL errors then rechecks all 51 before recording closure", async () => {
  await appKey();
  const prs = Array.from({ length: 51 }, (_, i) => ({ ...node, id: "PR_" + i, number: i + 1 }));
  upstream((v) =>
    v.query.includes("is:open")
      ? { data: { search: { ...empty.data.search, issueCount: 51, nodes: prs } } }
      : empty,
  );
  await cron();

  expect(await count()).toBe(51);
  let partial = true;
  upstream((v) =>
    v.ids
      ? {
          data: {
            nodes: v.ids.map((id) => ({
              ...prs.find((p) => p.id === id),
              state: "CLOSED",
              closedAt: timestamp,
            })),
          },
          errors: partial ? [{ type: "FORBIDDEN" }] : [],
        }
      : empty,
  );
  await cron();
  expect(await count()).toBe(51);
  expect(
    await env.DB.prepare("select last_status from github_installations").first("last_status"),
  ).toBe("error");
  partial = false;
  await cron();
  expect(await count()).toBe(0);
  expect(
    await env.DB.prepare(
      "select count(*) as n from github_pull_requests where state='CLOSED'",
    ).first("n"),
  ).toBe(51);
});
it("preserves a private revocation across a temporary configuration exclusion", async () => {
  const original = bindings.GITHUB_SYNC_CONFIG_JSON;
  try {
    await appKey();
    upstream(
      () => empty,
      () => Response.json({ repositories: [], total_count: 0 }),
    );
    await post("repository", { action: "archived" });
    await post("repository", { action: "deleted" });
    await cron();
    expect(await exclusionReason("acme/worker-api")).toBe("revoked");
    bindings.GITHUB_SYNC_CONFIG_JSON = JSON.stringify({
      allowed_owners: [{ login: "acme", type: "org", installation_id: 2 }],
      include_private: true,
      exclude_repos: ["acme/worker-api"],
    });
    await cron();
    expect(
      await env.DB.prepare(
        "select reason from github_excluded_repos where repo_key='acme/worker-api' order by reason",
      ).raw(),
    ).toEqual([["config_excluded"], ["revoked"]]);
    bindings.GITHUB_SYNC_CONFIG_JSON = original;
    await cron();
    expect(await exclusionReason("acme/worker-api")).toBe("revoked");
  } finally {
    bindings.GITHUB_SYNC_CONFIG_JSON = original;
  }
});
it("omits private PRs without recording a revocation when private sync is disabled", async () => {
  const original = bindings.GITHUB_SYNC_CONFIG_JSON;
  try {
    await appKey();
    upstream(() => ({ data: { repository: { pullRequest: node } } }));
    await post("pull_request", { action: "opened", number: 7 });
    expect(await row()).toMatchObject({ is_accessible: 1 });
    bindings.GITHUB_SYNC_CONFIG_JSON = original.replace(
      '"include_private":true',
      '"include_private":false',
    );
    expect((await post("pull_request", { action: "edited", number: 7 })).status).toBe(202);
    const stored = await env.DB.prepare(
      "select is_accessible,is_excluded from github_repositories",
    ).first();
    const pr = await row();
    upstream(() => empty);
    await cron();
    expect(await env.DB.prepare("select * from github_repositories").first()).toBeNull();
    expect(await exclusionReason("acme/worker-api")).toBeNull();
    expect(stored).toEqual({ is_accessible: 1, is_excluded: 1 });
    expect(pr).toMatchObject({ is_accessible: 0 });
  } finally {
    bindings.GITHUB_SYNC_CONFIG_JSON = original;
  }
});
it("applies new privacy policy on the next signed event, including already queued work", async () => {
  const original = bindings.GITHUB_SYNC_CONFIG_JSON;
  try {
    upstream(() => empty);
    await post("pull_request", { action: "opened", number: 7 });
    bindings.GITHUB_SYNC_CONFIG_JSON = original.replace(
      '"include_private":true',
      '"include_private":false',
    );
    expect((await post("pull_request", { action: "edited", number: 7 })).status).toBe(202);
    expect(await env.DB.prepare("select * from github_pending_refreshes").first()).toBeNull();
    expect(
      await env.DB.prepare(
        "select * from github_repositories where is_accessible=1 and is_excluded=0",
      ).first(),
    ).toBeNull();
  } finally {
    bindings.GITHUB_SYNC_CONFIG_JSON = original;
  }
});
it("publishes the full configured owner list even before the first Cron tick", async () => {
  const original = bindings.GITHUB_SYNC_CONFIG_JSON;
  try {
    bindings.GITHUB_SYNC_CONFIG_JSON = JSON.stringify({
      allowed_owners: [
        { login: "acme", type: "org", installation_id: 2 },
        { login: "Octocat", type: "user" },
      ],
    });
    await post("installation", { action: "created", repository: undefined });
    expect(
      (
        await env.DB.prepare(
          "select owner_login from github_configured_owners order by owner_login",
        ).all()
      ).results,
    ).toEqual([{ owner_login: "acme" }, { owner_login: "octocat" }]);
  } finally {
    bindings.GITHUB_SYNC_CONFIG_JSON = original;
  }
});
it("backfills older closed PRs after a missed inventory addition or restoration without a webhook revision", async () => {
  await appKey();
  const old = new Date(Date.now() - 7 * 86_400_000).toISOString();
  let available = false;
  upstream(
    (v) => {
      const start = v.query.split("updated:")[1]?.split("..")[0];
      if (start && Date.parse(start) <= Date.parse(old)) {
        return {
          data: {
            search: {
              ...empty.data.search,
              issueCount: 1,
              nodes: [{ ...node, state: "CLOSED", updatedAt: old, closedAt: old }],
            },
          },
        };
      }
      return empty;
    },
    () =>
      Response.json({
        repositories: available ? [repository] : [],
        total_count: Number(available),
      }),
  );
  for (const visible of [false, true, false, true]) {
    available = visible;
    await cron();
    if (visible) {
      expect(await row()).toMatchObject({ state: "CLOSED", closed_at: old });
    } else {
      expect(await row()).toBeNull();
    }
  }
});
const pr = (number: number) => ({ ...node, id: "PR_" + number, number });
const orphan = (number: number) =>
  env.DB.prepare("insert into github_pending_refreshes values(3,?,99,1,'webhook',0,?,?)").bind(
    number,
    timestamp,
    timestamp,
  );
it("keeps coverage in progress until the eleventh queued PR has drained", async () => {
  await appKey();
  upstream((v) => {
    if (v.ids) {
      return { data: { nodes: v.ids.map((id) => pr(Number(id.slice(3)))) } };
    }
    return v.number ? { data: { repository: { pullRequest: pr(v.number) } } } : empty;
  });
  await post("repository", { action: "archived" });
  await env.DB.batch(
    Array.from({ length: 11 }, (_, i) =>
      env.DB.prepare("insert into github_pending_refreshes values(3,?,2,1,'webhook',0,?,?)").bind(
        i + 1,
        timestamp,
        timestamp,
      ),
    ),
  );
  await cron();
  expect(await env.DB.prepare("select * from github_installations").first()).toMatchObject({
    last_status: "in_progress",
    last_full_sync_at: null,
  });
  expect(await count()).toBe(10);
  await cron();
  expect(await count()).toBe(11);
  expect(await env.DB.prepare("select * from github_installations").first()).toMatchObject({
    last_status: "ok",
    last_full_sync_at: expect.any(String),
  });
});
it("rechecks exclusions for all repositories on the next unrelated signed delivery", async () => {
  const original = bindings.GITHUB_SYNC_CONFIG_JSON;
  try {
    upstream(() => empty);
    await post("pull_request", { action: "opened", number: 7 });
    const other = { ...repository, id: 4, full_name: "Acme/cli-tool" };
    await post("repository", { action: "renamed", repository: other }, "prior");
    bindings.GITHUB_SYNC_CONFIG_JSON = JSON.stringify({
      allowed_owners: [{ login: "acme", type: "org", installation_id: 2 }],
      include_private: true,
      exclude_repos: ["ACME/worker-api", "ACME/unlisted"],
    });
    await post("repository", { action: "renamed", repository: other }, "prior");
    expect(await exclusionReason("acme/unlisted")).toBeNull();
    expect(
      await env.DB.prepare(
        "select is_excluded from github_repositories where repo_github_id=3",
      ).first("is_excluded"),
    ).toBe(0);
    await post("repository", { action: "archived", repository: other });
    expect(await exclusionReason("acme/unlisted")).toBe("config_excluded");
    expect(
      await env.DB.prepare(
        "select is_excluded from github_repositories where repo_github_id=3",
      ).first("is_excluded"),
    ).toBe(1);
    expect(await env.DB.prepare("select * from github_pending_refreshes").first()).toBeNull();
    bindings.GITHUB_SYNC_CONFIG_JSON = original;
    await cron();
    expect(await exclusionReason("acme/unlisted")).toBeNull();
  } finally {
    bindings.GITHUB_SYNC_CONFIG_JSON = original;
  }
});
it("ignores and purges old installation jobs after a repository changes installations", async () => {
  await appKey();
  upstream(() => ({ data: { repository: { pullRequest: node } } }));
  await post("pull_request", { action: "opened", number: 7 });

  await orphan(9).run();
  let injected = false;
  upstream(async (v) => {
    if (v.query?.includes("is:open") && !injected) {
      injected = true;
      await env.DB.batch([orphan(7), orphan(8)]);
      return {
        data: {
          search: {
            ...empty.data.search,
            issueCount: 1,
            nodes: [{ ...node, id: "PR_8", number: 8 }],
          },
        },
      };
    }
    if (v.ids) {
      return { data: { nodes: [{ ...node, state: "CLOSED", closedAt: timestamp }] } };
    }
    return empty;
  });
  await cron();
  expect(
    await env.DB.prepare("select pr_number,state from github_pull_requests order by pr_number")
      .all()
      .then((r) => r.results),
  ).toEqual([
    { pr_number: 7, state: "CLOSED" },
    { pr_number: 8, state: "OPEN" },
  ]);
  expect(
    await env.DB.prepare("select * from github_pending_refreshes where pr_number=9").first(),
  ).toBeNull();
});
