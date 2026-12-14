import type { Env } from "./types";
import {
  settings,
  allowed,
  excluded,
  excludeStored,
  revision,
  active,
  members,
  repoRow,
  clearRestoredRepos,
  configuredOwners,
  syncExcludedRepos,
  health,
} from "./github-store";
import type { Repo, Installation } from "./github-store";
import { access, jwt, drain } from "./github-api";
const ignored = () => Response.json({ status: "ignored" }, { status: 202 });
export async function webhook(req: Request, env: Env) {
  const secret = env.GITHUB_WEBHOOK_SECRET;
  const signature = req.headers.get("x-hub-signature-256") ?? "";
  const bytes = new Uint8Array(1024 * 1024);
  let size = 0;
  if (req.body) {
    const stream = req.body;
    const reader = stream.getReader();
    while (true) {
      const result = await reader.read();
      if (result.done) {
        break;
      }
      const value: unknown = result.value;
      if (!ArrayBuffer.isView(value)) {
        return new Response(null, { status: 400 });
      }
      const chunk = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      if (size + chunk.length > bytes.length) {
        return new Response(null, { status: 413 });
      }
      bytes.set(chunk, size);
      size += chunk.length;
    }
  }
  if (!secret || !/^sha256=[0-9a-f]{64}$/.test(signature)) {
    return new Response(null, { status: 401 });
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const mac = Uint8Array.from(signature.slice(7).match(/../g) ?? [], (x) => Number.parseInt(x, 16));
  const raw = bytes.subarray(0, size);
  if (!(await crypto.subtle.verify("HMAC", key, mac, raw))) {
    return new Response(null, { status: 401 });
  }
  const event = req.headers.get("x-github-event");
  if (event === "ping") {
    return Response.json({ status: "ok" });
  }

  const delivery = req.headers.get("x-github-delivery");
  if (!event || !delivery) {
    return new Response(null, { status: 400 });
  }
  let p: Payload;
  try {
    p = await new Response(raw).json<Payload>();
  } catch {
    return new Response(null, { status: 400 });
  }
  const action = event === "status" ? p.state : p.action;
  if (!events.get(event)?.includes(action)) {
    return ignored();
  }
  const cfg = settings(env),
    ins = p.installation,
    r = p.repository;
  const lifecycle = event === "installation" || event === "installation_repositories";
  const account = lifecycle ? ins?.account : r?.owner;
  const id = ins?.id;
  const owner = allowed(cfg, id, account);
  const db = env.DB;
  const now = new Date().toISOString(),
    nonce = crypto.randomUUID();
  // A duplicate inserts no receipt. Only this batch's nonce can authorize its mutations.
  const gate = `exists(select 1 from github_webhook_deliveries where revision=${revision} and receipt='${nonce}')`;
  const batch = [
    receipt(db, delivery, event, now, nonce),
    ...configuredOwners(db, cfg, now, gate),
    ...syncExcludedRepos(db, cfg, now, gate),
    excludeStored(db, cfg, gate),
    db.prepare(
      `delete from github_pending_refreshes where ${gate} and repo_github_id in(select repo_github_id from github_repositories where is_excluded=1)`,
    ),
  ];
  const transfer = event === "repository" && action === "transferred";
  if (
    !owner ||
    !account ||
    !Number.isSafeInteger(id) ||
    (!lifecycle && r.full_name.split("/")[0]?.toLowerCase() !== owner.login)
  ) {
    if (
      transfer &&
      r &&
      Number.isSafeInteger(id) &&
      (await db
        .prepare("select 1 from github_repositories where installation_id=? and repo_github_id=?")
        .bind(id, r.id)
        .first())
    ) {
      const [record] = await db.batch([...batch, ...revoke(db, id, r.id, gate)]);
      return Response.json({ status: record?.meta.changes ? "ok" : "duplicate" });
    }
    return new Response(null, { status: 403 });
  }
  const blocked = !lifecycle && excluded(cfg, r.full_name, r.private);

  const status =
    action === "deleted" && event === "installation"
      ? "removed"
      : action === "suspend" || ins.suspended_at
        ? "suspended"
        : "active";
  batch.push(
    db
      .prepare(`insert into github_installations(installation_id,owner_github_id,owner_login,owner_type,status,suspended_at,updated_at,sync_revision,repository_selection)
select ?,?,?,?,?,?,?,${revision},? where ${gate} on conflict(installation_id) do ${event === "installation" ? "update set status=excluded.status,suspended_at=excluded.suspended_at,updated_at=excluded.updated_at,sync_revision=excluded.sync_revision,last_full_sync_at=null" : "nothing"}`)
      .bind(
        id,
        account.id,
        owner.login,
        owner.type,
        status,
        ins.suspended_at ?? null,
        now,
        ins.repository_selection ?? "all",
      ),
  );
  if (event === "installation" && status !== "active") {
    batch.push(
      db
        .prepare(`delete from github_pending_refreshes where installation_id=? and ${gate}`)
        .bind(id),
      db
        .prepare(
          `update github_repositories set is_accessible=0,sync_revision=${revision} where installation_id=? and ${gate}`,
        )
        .bind(id),
    );
  }
  const repos = lifecycle
    ? ((action === "removed" ? p.repositories_removed : (p.repositories_added ?? p.repositories)) ??
      [])
    : [r];
  for (const repo of repos) {
    if (action === "removed" || action === "deleted") {
      batch.push(...revoke(db, id, repo.id, gate));
      continue;
    }
    if (excluded(cfg, repo.full_name, repo.private)) {
      batch.push(
        db
          .prepare(`update github_repositories set is_excluded=1,sync_revision=${revision}
          where installation_id=? and repo_github_id=? and ${gate}`)
          .bind(id, repo.id),
        db
          .prepare(`update github_pull_requests set is_accessible=0,sync_revision=${revision}
          where repo_github_id in (select repo_github_id from github_repositories
          where installation_id=? and repo_github_id=?) and ${gate}`)
          .bind(id, repo.id),
        clearPending(db, id, repo.id, gate),
      );
      continue;
    }
    if (repo.full_name.split("/")[0]?.toLowerCase() !== owner.login) {
      continue;
    }
    batch.push(repoRow(db, repo, id, now, gate, revision, lifecycle || event === "repository"));
    if (event === "repository") {
      continue;
    }
    const ci = event === "check_suite" || event === "status";
    const invalidate = ci && ["requested", "rerequested", "pending"].includes(action);
    const sha = p.check_suite?.head_sha ?? p.sha;
    const listed = p.check_suite?.pull_requests?.map((pr) => pr.number) ?? [];
    const number = lifecycle ? 0 : (p.pull_request?.number ?? p.number);
    if (!ci && !Number.isSafeInteger(number)) {
      continue;
    }
    const bySha = ci && (invalidate || !listed.length);
    const targets = bySha
      ? "select pr_number from github_pull_requests where repo_github_id=? and state='OPEN' and head_sha=?"
      : "select value as pr_number from json_each(?)";
    const targetArgs = bySha ? [repo.id, sha] : [JSON.stringify(ci ? listed : [number])];
    batch.push(
      db
        .prepare(`insert into github_pending_refreshes(repo_github_id,installation_id,pr_number,sync_revision,reason,next_retry_at,updated_at)
select r.repo_github_id,i.installation_id,t.pr_number,${revision},?,?,? from ${members} cross join (${targets}) t where ${active} and i.installation_id=? and r.repo_github_id=? and ${gate}
on conflict(repo_github_id,pr_number) do update set installation_id=excluded.installation_id,sync_revision=excluded.sync_revision,attempts=0,next_retry_at=excluded.next_retry_at,updated_at=excluded.updated_at,reason=excluded.reason`)
        .bind(lifecycle ? "repo_added" : "webhook", now, now, ...targetArgs, id, repo.id),
      db
        .prepare(
          `update github_pull_requests set sync_revision=${revision}${invalidate ? ",ci_state='PENDING',ci_head_sha=head_sha,failed_checks_json=null" : ""} where repo_github_id=? and pr_number in (select pr_number from github_pending_refreshes where sync_revision=${revision}) and ${gate}`,
        )
        .bind(repo.id),
    );
  }
  batch.push(clearRestoredRepos(db, gate));
  const [record] = await db.batch(batch);
  if (!record?.meta.changes) {
    return Response.json({ status: "duplicate" });
  }
  await health(db, now, false).run();
  if (
    !blocked &&
    !lifecycle &&
    event !== "repository" &&
    !["pending", "requested", "rerequested"].includes(action)
  ) {
    try {
      await drain(db, id, cfg, await access(id, await jwt(env)), record.meta.last_row_id);
    } catch {
      /* Cron owns durable retries. */
    }
  }
  return blocked ? ignored() : Response.json({ status: "ok" });
}
interface Payload {
  sha: string;
  check_suite?: { head_sha: string; pull_requests?: Array<{ number: number }> };
  action: string;
  state: string;
  installation: Installation;
  repository: Repo;
  repositories?: Array<Repo>;
  repositories_added?: Array<Repo>;
  repositories_removed?: Array<Repo>;
  pull_request?: { number: number };
  number: number;
}
const events = new Map([
  ["status", ["pending", "success", "error", "failure"]],
  ["check_suite", ["requested", "rerequested", "completed"]],
  ["installation", ["created", "suspend", "unsuspend", "deleted"]],
  ["installation_repositories", ["added", "removed"]],
  [
    "repository",
    ["renamed", "transferred", "archived", "unarchived", "privatized", "publicized", "deleted"],
  ],
  [
    "pull_request",
    [
      "opened",
      "edited",
      "closed",
      "reopened",
      "synchronize",
      "converted_to_draft",
      "ready_for_review",
      "labeled",
      "unlabeled",
    ],
  ],
  ["pull_request_review", ["submitted", "dismissed"]],
]);
function receipt(db: D1Database, delivery: string, event: string, now: string, nonce: string) {
  return db
    .prepare(
      "insert into github_webhook_deliveries(delivery_id,event_name,received_at,receipt) select ?,?,?,? where not exists(select 1 from github_webhook_deliveries where delivery_id=?)",
    )
    .bind(delivery, event, now, nonce, delivery);
}
function revoke(db: D1Database, id: number, repo: number, gate: string) {
  return [
    db
      .prepare(
        `update github_repositories set is_accessible=0,sync_revision=${revision} where installation_id=? and repo_github_id=? and ${gate}`,
      )
      .bind(id, repo),
    clearPending(db, id, repo, gate),
  ];
}
function clearPending(db: D1Database, id: number, repo: number, gate: string) {
  return db
    .prepare(
      `delete from github_pending_refreshes where installation_id=? and repo_github_id=? and ${gate}`,
    )
    .bind(id, repo);
}
