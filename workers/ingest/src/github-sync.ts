import { sweep } from "./github-sweep";
import type { Env } from "./types";
import { access, jwt, request, drain } from "./github-api";
import {
  settings,
  allowed,
  excluded,
  excludeStored,
  health,
  clearRestoredRepos,
  configuredOwners,
  syncExcludedRepos,
  repoRow,
  revision,
} from "./github-store";
import type { Config, Installation, Repo } from "./github-store";

async function inventory(token: string, installations: true): Promise<Array<Installation>>;
async function inventory(token: string, installations: false): Promise<Array<Repo>>;
async function inventory(token: string, installations: boolean) {
  const path = installations ? "/app/installations" : "/installation/repositories";
  const all: Array<Installation | Repo> = [];
  for (let page = 1; ; page++) {
    const response = await request(path + "?per_page=100&page=" + page, token);
    const body = await response.json<
      Array<Installation> | { repositories: Array<Repo>; total_count: number }
    >();
    if (Array.isArray(body) !== installations) {
      throw Error("Invalid inventory");
    }
    const rows = Array.isArray(body) ? body : body.repositories;
    if (!Array.isArray(rows) || rows.some((r) => !Number.isSafeInteger(r.id))) {
      throw Error("Invalid page");
    }
    all.push(...rows);
    const link = response.headers.get("Link");
    if (link?.includes('rel="next"') || (!link && rows.length === 100 && Array.isArray(body))) {
      continue;
    }
    if (!Array.isArray(body) && new Set(all.map((r) => r.id)).size !== body.total_count) {
      if (!link && rows.length === 100 && all.length < body.total_count) {
        continue;
      }
      throw Error("Incomplete inventory");
    }
    return all;
  }
}
function purge(db: D1Database, now: string) {
  const revoked =
    "select repo_github_id from github_repositories join github_installations using(installation_id) where is_accessible=0 or is_excluded=1 or status!='active'";
  return [
    db.prepare(
      `delete from github_pending_refreshes where repo_github_id in (${revoked}) or not exists(select 1 from github_repositories r where r.repo_github_id=github_pending_refreshes.repo_github_id and r.installation_id=github_pending_refreshes.installation_id)`,
    ),
    db.prepare(
      `delete from github_pull_requests where repo_github_id in (${revoked}) or is_accessible=0`,
    ),
    db
      .prepare(`insert into github_excluded_repos(repo_key,reason,updated_at)
      select repo_key,case when is_excluded=1 then 'config_excluded' else 'revoked' end,?
      from github_repositories where is_private=1 and repo_github_id in (${revoked})
      on conflict(repo_key) do update set reason=case
        when github_excluded_repos.reason='config_excluded' or excluded.reason='config_excluded'
        then 'config_excluded' else 'revoked' end, updated_at=excluded.updated_at`)
      .bind(now),
    db.prepare(`delete from github_repositories where repo_github_id in (${revoked})`),
    clearRestoredRepos(db),
    db.prepare(
      "delete from sync_cursors where producer_id in (select 'pull-github:'||installation_id from github_installations where status!='active')",
    ),
  ];
}
async function reconcile(
  db: D1Database,
  cfg: Config,
  app: string,
  ins: Installation,
  now: string,
  rev: number,
) {
  const id = ins.id;
  try {
    const token = await access(id, app);
    const repos = (await inventory(token, false)).filter(
      (r) =>
        r.full_name.split("/")[0]?.toLowerCase() === ins.account.login.toLowerCase() &&
        !excluded(cfg, r.full_name, r.private),
    );
    const gate = `exists(select 1 from github_installations where installation_id=${id} and status='active' and sync_revision<=${rev})`;
    const inventoryIds = JSON.stringify(repos.map((r) => r.id));
    // Compare against the previous membership before the inventory upserts restore access.
    const added = `select value from json_each(?) where ${gate} and not exists(
      select 1 from github_repositories where repo_github_id=value and
      (sync_revision>? or (installation_id=? and is_accessible=1 and is_excluded=0)))`;
    await db.batch([
      db
        .prepare(`insert into github_pending_refreshes(repo_github_id,pr_number,installation_id,sync_revision,reason,next_retry_at,updated_at)
      select value,0,?,?,'repo_added',?,? from (${added}) where true
      on conflict(repo_github_id,pr_number) do update set installation_id=excluded.installation_id,sync_revision=excluded.sync_revision,reason=excluded.reason,attempts=0,next_retry_at=excluded.next_retry_at,updated_at=excluded.updated_at
      where github_pending_refreshes.sync_revision<=excluded.sync_revision`)
        .bind(id, rev, now, now, inventoryIds, rev, id),
      // Inventory can change without a new webhook revision, even during a paginated sweep.
      db
        .prepare(
          `update sync_cursors set in_progress_json=null where producer_id=? and exists(${added})`,
        )
        .bind("pull-github:" + id, inventoryIds, rev, id),
      ...repos.map((r) => repoRow(db, r, id, now, gate, String(rev), true)),
      db
        .prepare(
          `update github_repositories set is_accessible=0 where installation_id=? and sync_revision<=? and repo_github_id not in(select value from json_each(?)) and ${gate}`,
        )
        .bind(id, rev, inventoryIds),
      db
        .prepare(
          `update github_installations set last_inventory_at=? where installation_id=? and ${gate}`,
        )
        .bind(now, id),
      ...purge(db, now),
    ]);
    const result = await drain(db, id, cfg, token);
    if (result === "in_progress") {
      await db
        .prepare(
          "update github_installations set last_status='in_progress',last_attempt_at=?,last_error=null where installation_id=?",
        )
        .bind(now, id)
        .run();
      return false;
    }
    if (result === "error") {
      throw Error("Refresh failed");
    }
    return await sweep(db, cfg, id, ins.account.login, token, now, rev);
  } catch {
    await db
      .prepare(
        "update github_installations set last_status='error',last_error='GitHub reconciliation failed',last_attempt_at=? where installation_id=?",
      )
      .bind(now, id)
      .run();
    return false;
  }
}
export async function syncGithub(env: Env, now: string) {
  if (!env.GITHUB_SYNC_CONFIG_JSON) {
    return;
  }
  const db = env.DB;
  try {
    const cfg = settings(env);
    const rev = Number(await db.prepare("select " + revision + " as rev").first("rev"));
    await db.batch([
      ...configuredOwners(db, cfg, now),
      ...syncExcludedRepos(db, cfg, now),
      db.prepare(
        `update github_installations set status='removed',last_full_sync_at=null where not exists(select 1 from github_configured_owners c where c.owner_login=github_installations.owner_login and c.owner_type=github_installations.owner_type and (expected_install_id is null or expected_install_id=installation_id))`,
      ),
      excludeStored(db, cfg),
      ...purge(db, now),
    ]);
    const app = await jwt(env);
    const installations = (await inventory(app, true)).filter((i) => allowed(cfg, i.id, i.account));
    await db.batch([
      ...installations.map((i) =>
        db
          .prepare(`insert into github_installations(installation_id,owner_github_id,owner_login,owner_type,status,suspended_at,repository_selection,updated_at,sync_revision)
values(?,?,?,?,?,?,?,?,?) on conflict(installation_id) do update set status=excluded.status,suspended_at=excluded.suspended_at,repository_selection=excluded.repository_selection,owner_login=excluded.owner_login,owner_type=excluded.owner_type,updated_at=excluded.updated_at,last_full_sync_at=case when excluded.status='active' then last_full_sync_at end where sync_revision<=excluded.sync_revision`)
          .bind(
            i.id,
            i.account.id,
            i.account.login.toLowerCase(),
            i.account.type === "Organization" ? "org" : "user",
            i.suspended_at ? "suspended" : "active",
            i.suspended_at ?? null,
            i.repository_selection ?? "all",
            now,
            rev,
          ),
      ),
      db
        .prepare(
          "update github_installations set status='removed',last_full_sync_at=null where sync_revision<=? and installation_id not in(select value from json_each(?))",
        )
        .bind(rev, JSON.stringify(installations.map((i) => i.id))),
      ...purge(db, now),
    ]);
    const results = await Promise.allSettled(
      installations.filter((i) => !i.suspended_at).map((i) => reconcile(db, cfg, app, i, now, rev)),
    );
    await health(
      db,
      now,
      true,
      results.length !== cfg.allowed_owners.length ||
        results.some((r) => r.status === "rejected" || !r.value),
    ).run();
  } catch {
    await db.batch([
      db
        .prepare(
          "update github_installations set last_status='error',last_error='GitHub discovery failed',last_attempt_at=? where status='active'",
        )
        .bind(now),
      health(db, now, true, true),
    ]);
  }
}
