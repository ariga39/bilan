import type { Env } from "./types";
import { active, members, excluded } from "./github-store";
import type { Config } from "./github-store";
const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const base64 = (s: string) => btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
export async function jwt(env: Env) {
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) {
    throw Error("Missing App credentials");
  }
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(atob(env.GITHUB_APP_PRIVATE_KEY.replaceAll(/-----[^-]+-----|\s/g, "")), (c) =>
      c.charCodeAt(0),
    ),
    algorithm,
    false,
    ["sign"],
  );
  const now = Math.floor(Date.now() / 1000);
  const body =
    base64(JSON.stringify({ alg: "RS256", typ: "JWT" })) +
    "." +
    base64(JSON.stringify({ iat: now - 60, exp: now + 540, iss: env.GITHUB_APP_ID }));
  return (
    body +
    "." +
    base64(
      String.fromCharCode(
        ...new Uint8Array(await crypto.subtle.sign(algorithm, key, new TextEncoder().encode(body))),
      ),
    )
  );
}
export async function request(
  path: string,
  token: string,
  body?: { query?: string; variables?: Variables },
) {
  const response = await fetch("https://api.github.com" + path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + token,
      "User-Agent": "bilan",
      "Content-Type": "application/json",
    },
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
    body: body ? JSON.stringify(body) : null,
  });
  if (!response.ok) {
    throw Error("GitHub API unavailable");
  }
  return response;
}
export async function access(id: number, app: string) {
  const { token } = await (
    await request("/app/installations/" + id + "/access_tokens", app, {})
  ).json<{ token: string }>();
  if (!token) {
    throw Error("No installation token");
  }
  return token;
}
type Variables = {
  owner?: string | undefined;
  name?: string | undefined;
  number?: number;
  query?: string;
  cursor?: string | null;
  ids?: Array<string>;
};
export async function graph<T>(token: string, query: string, variables: Variables, stale = false) {
  const { data, errors } = await (
    await request("/graphql", token, { query, variables })
  ).json<{ data: T; errors?: Array<{ type: string; path?: Array<string | number> }> }>();
  if (
    !data ||
    errors?.some(
      (e) => !stale || e.type !== "NOT_FOUND" || e.path?.length !== 2 || e.path[0] !== "nodes",
    )
  ) {
    throw Error("Incomplete GitHub response");
  }
  return { data, missing: new Set(errors?.map((e) => e.path?.[1])) };
}
export const fields = `id number title url state isDraft repository{databaseId nameWithOwner isPrivate}
author{login __typename ... on Node{id}} headRefName baseRefName headRefOid additions deletions changedFiles
mergeable mergeStateStatus reviewDecision createdAt updatedAt mergedAt closedAt
commits(last:1){nodes{commit{oid statusCheckRollup{state contexts(first:5){totalCount nodes{... on CheckRun{name conclusion} ... on StatusContext{context state}}}}}}}`;
export interface PR {
  id: string;
  number: number;
  title: string;
  url: string;
  state: string;
  isDraft: boolean;
  repository: { databaseId: number; nameWithOwner: string; isPrivate: boolean };
  author?: { login: string; id: string; __typename: string } | null;
  headRefName: string;
  baseRefName: string;
  headRefOid: string;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  mergeable?: string;
  mergeStateStatus?: string;
  reviewDecision?: string;
  createdAt: string;
  updatedAt: string;
  mergedAt?: string;
  closedAt?: string;
  commits?: {
    nodes: Array<{
      commit: {
        oid: string;
        statusCheckRollup?: {
          state: string;
          contexts: {
            totalCount: number;
            nodes?: Array<{ name?: string; context?: string; state?: string; conclusion?: string }>;
          };
        };
      };
    }>;
  };
}
export interface Job {
  repo_github_id: number;
  pr_number: number;
  installation_id: number;
  sync_revision: number;
  repo_key: string;
  attempts: number;
}
export function snapshot(
  db: D1Database,
  p: PR,
  id: number,
  rev: number,
  cfg: Config,
  sweep: string | null = null,
  job?: Job,
) {
  const repo = p.repository.databaseId,
    key = p.repository.nameWithOwner.toLowerCase();
  if (
    excluded(cfg, key, p.repository.isPrivate) ||
    !cfg.allowed_owners.some(
      (o) => o.login === key.split("/")[0] && (!o.installation_id || o.installation_id === id),
    )
  ) {
    return [];
  }
  const commit = p.commits?.nodes[0]?.commit,
    roll = commit?.statusCheckRollup;
  const failures = roll?.contexts.nodes
    ?.filter((n) =>
      ["ERROR", "FAILURE", "TIMED_OUT", "ACTION_REQUIRED"].includes(n.conclusion ?? n.state ?? ""),
    )
    .map((n) => (n.name ?? n.context)?.slice(0, 128))
    .slice(0, 5);
  const data = {
    github_id: p.id,
    repo_github_id: repo,
    repo_key: key,
    pr_number: p.number,
    title: p.title.slice(0, 256),
    html_url: p.url,
    state: p.state,
    is_draft: Number(!!p.isDraft),
    author_login: p.author?.login,
    author_github_id: p.author?.id,
    author_is_bot: Number(["Bot", "Mannequin"].includes(p.author?.__typename ?? "")),
    head_ref: p.headRefName ?? "",
    base_ref: p.baseRefName ?? "",
    head_sha: p.headRefOid,
    additions: p.additions,
    deletions: p.deletions,
    changed_files: p.changedFiles,
    mergeable: p.mergeable,
    merge_state_status: p.mergeStateStatus,
    review_decision: p.reviewDecision,
    ci_state: roll?.contexts.totalCount === 0 ? "NONE" : roll?.state,
    ci_head_sha: commit?.oid,
    failed_checks_json: failures?.length ? JSON.stringify(failures) : null,
    created_at: p.createdAt,
    updated_at: p.updatedAt,
    merged_at: p.mergedAt,
    closed_at: p.closedAt,
    sync_revision: rev,
    synced_at: new Date().toISOString(),
    is_accessible: 1,
    seen_sweep: sweep,
  };
  const cols = Object.keys(data);
  const membership = `exists(select 1 from ${members} where ${active} and i.installation_id=? and r.repo_github_id=? and r.repo_key=?)`;
  const args = [id, repo, key];
  const match = "repo_github_id=? and pr_number=? and installation_id=? and sync_revision=?";
  const jobArgs = [repo, p.number, id, rev];
  const guard = job
    ? `exists(select 1 from github_pending_refreshes where ${match})`
    : `not exists(select 1 from github_pending_refreshes where repo_github_id=? and pr_number=? and installation_id=?)`;
  const write = db
    .prepare(`insert into github_pull_requests(${cols}) select ${cols.map(() => "?")} where ${membership} and ${guard}
on conflict(repo_github_id,pr_number) do update set ${cols.map((c) => c + "=excluded." + c)} where github_pull_requests.sync_revision<=excluded.sync_revision`)
    .bind(
      ...Object.values(data).map((v) => v ?? null),
      ...args,
      ...(job ? jobArgs : [repo, p.number, id]),
    );
  if (!job) {
    return [write];
  }
  return [
    write,
    p.state === "OPEN" && p.mergeable === "UNKNOWN" && job.attempts < 4
      ? retry(db, job, "unknown_mergeable")
      : db
          .prepare(`delete from github_pending_refreshes where ${match} and ${membership}`)
          .bind(...jobArgs, ...args),
  ];
}
function retry(db: D1Database, j: Job, reason: string) {
  return db
    .prepare(
      "update github_pending_refreshes set attempts=attempts+1,reason=?,next_retry_at=? where repo_github_id=? and pr_number=? and installation_id=? and sync_revision=?",
    )
    .bind(
      reason,
      new Date(Date.now() + 60_000 * 2 ** Math.min(j.attempts, 6)).toISOString(),
      j.repo_github_id,
      j.pr_number,
      j.installation_id,
      j.sync_revision,
    );
}
export async function drain(db: D1Database, id: number, cfg: Config, token: string, rev?: number) {
  const jobs = await db
    .prepare(
      `select q.*,r.repo_key from github_pending_refreshes q join github_repositories r using(repo_github_id,installation_id) join github_installations i using(installation_id) where ${active} and q.installation_id=? and pr_number>0 and ${rev === undefined ? "next_retry_at<=?" : "q.sync_revision=?"} order by next_retry_at limit 10`,
    )
    .bind(id, rev ?? new Date().toISOString())
    .all<Job>();
  let ok = true;
  await Promise.all(
    jobs.results.map(async (j) => {
      const [owner, name] = j.repo_key.split("/");
      try {
        const { data } = await graph<{ repository: { pullRequest: PR } }>(
          token,
          `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){${fields}}}}`,
          { owner, name, number: j.pr_number },
        );
        const p = data.repository.pullRequest;
        if (
          p.repository.databaseId !== j.repo_github_id ||
          p.number !== j.pr_number ||
          p.repository.nameWithOwner.toLowerCase() !== j.repo_key
        ) {
          throw Error("Unexpected PR");
        }
        const writes = snapshot(db, p, id, j.sync_revision, cfg, null, j);
        if (!writes.length) {
          throw Error("Excluded PR");
        }
        await db.batch(writes);
      } catch {
        ok = false;
        await retry(db, j, "webhook").run();
      }
    }),
  );
  if (rev !== undefined) {
    return;
  }
  const pending = await db
    .prepare(
      "select 1 from github_pending_refreshes where installation_id=? and pr_number>0 limit 1",
    )
    .bind(id)
    .first();
  if (pending) {
    return "in_progress";
  }
  return ok ? "ok" : "error";
}
