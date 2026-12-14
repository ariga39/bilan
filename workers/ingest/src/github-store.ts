import { z } from "zod";
import type { Env } from "./types";
const config = z.object({
  allowed_owners: z.array(
    z.object({
      login: z.string().toLowerCase(),
      type: z.enum(["org", "user"]),
      installation_id: z.number().int().positive().optional(),
    }),
  ),
  include_private: z.boolean().default(false),
  exclude_repos: z.array(z.string().toLowerCase()).default([]),
  initial_backfill_days: z.number().int().positive().default(30),
});
export type Config = z.infer<typeof config>;
export function settings(env: Env) {
  return config.parse(JSON.parse(env.GITHUB_SYNC_CONFIG_JSON ?? '{"allowed_owners":[]}'));
}
export interface Account {
  login: string;
  type: string;
  id: number;
}
export interface Installation {
  id: number;
  account: Account;
  suspended_at?: string | null;
  repository_selection?: string;
}
export interface Repo {
  id: number;
  owner?: Account;
  full_name: string;
  private: boolean;
  archived?: boolean;
  default_branch?: string;
  html_url?: string;
  pushed_at?: string;
}
export function allowed(c: Config, id: number, a?: Account) {
  return (
    a &&
    c.allowed_owners.find(
      (o) =>
        o.login === a.login.toLowerCase() &&
        a.type.toLowerCase() === (o.type === "org" ? "organization" : "user") &&
        (o.installation_id === undefined || o.installation_id === id),
    )
  );
}
export function excluded(c: Config, name: string, priv: boolean) {
  return (!c.include_private && priv) || c.exclude_repos.includes(name.toLowerCase());
}
export const revision = "(select coalesce(max(revision),0) from github_webhook_deliveries)";
export const active =
  "i.status='active' and r.is_accessible=1 and r.is_excluded=0 and r.owner=i.owner_login";
export const members = "github_repositories r join github_installations i using(installation_id)";
export function configuredOwners(db: D1Database, cfg: Config, now: string, guard = "1") {
  return [
    db
      .prepare(
        `delete from github_configured_owners where ${guard} and owner_login not in (select value from json_each(?))`,
      )
      .bind(JSON.stringify(cfg.allowed_owners.map((o) => o.login))),
    ...cfg.allowed_owners.map((o) =>
      db
        .prepare(
          `insert or replace into github_configured_owners(owner_login,owner_type,expected_install_id,updated_at) select ?,?,?,? where ${guard}`,
        )
        .bind(o.login, o.type, o.installation_id ?? null, now),
    ),
  ];
}
export function syncExcludedRepos(db: D1Database, cfg: Config, now: string, guard = "1") {
  const keys = JSON.stringify(cfg.exclude_repos);
  return [
    db
      .prepare(`delete from github_excluded_repos where ${guard} and reason='config_excluded'
      and repo_key not in (select value from json_each(?))`)
      .bind(keys),
    db
      .prepare(`insert into github_excluded_repos(repo_key,reason,updated_at)
      select value,'config_excluded',? from json_each(?) where ${guard}
      on conflict(repo_key) do update set reason=excluded.reason,updated_at=excluded.updated_at`)
      .bind(now, keys),
  ];
}
export function clearRestoredRepos(db: D1Database, guard = "1") {
  return db.prepare(`delete from github_excluded_repos where ${guard} and reason='revoked'
    and repo_key in (select r.repo_key from ${members} where ${active})`);
}
export function excludeStored(db: D1Database, cfg: Config, gate = "1") {
  return db
    .prepare(`update github_repositories set is_excluded=1,sync_revision=${revision}
where ${gate} and is_excluded=0 and ((is_private=1 and ?=0) or repo_key in(select value from json_each(?)))`)
    .bind(Number(cfg.include_private), JSON.stringify(cfg.exclude_repos));
}
export function health(db: D1Database, now: string, pull: boolean, error = false) {
  return db
    .prepare(`insert into producers(producer_id,mode,display_name,scopes_json,expected_interval_seconds,last_attempt_at,last_heartbeat_at,last_status,last_error,updated_at)
values(?,?,'GitHub','[]',?,?,?,?,?,?) on conflict(producer_id) do update set last_attempt_at=excluded.last_attempt_at,last_heartbeat_at=coalesce(excluded.last_heartbeat_at,producers.last_heartbeat_at),last_status=excluded.last_status,last_error=excluded.last_error,updated_at=excluded.updated_at`)
    .bind(
      pull ? "pull-github" : "github-webhook",
      pull ? "pull" : "push",
      pull ? 1800 : 0,
      now,
      error ? null : now,
      error ? "error" : "ok",
      error ? "GitHub sync incomplete" : null,
      now,
    );
}
export function repoRow(
  db: D1Database,
  r: Repo,
  id: number,
  now: string,
  guard: string,
  rev: string,
  refresh: boolean,
) {
  const key = r.full_name.toLowerCase();
  const [owner, name] = key.split("/");
  return db
    .prepare(`insert into github_repositories(repo_github_id,installation_id,repo_key,full_name,owner,name,is_private,is_archived,default_branch,html_url,pushed_at,updated_at,sync_revision)
select ?,?,?,?,?,?,?,?,?,?,?,?,${rev} where ${guard}
on conflict(repo_github_id) do ${refresh ? `update set installation_id=excluded.installation_id,repo_key=excluded.repo_key,full_name=excluded.full_name,owner=excluded.owner,name=excluded.name,is_private=excluded.is_private,is_archived=excluded.is_archived,default_branch=excluded.default_branch,html_url=excluded.html_url,pushed_at=excluded.pushed_at,updated_at=excluded.updated_at,is_accessible=1,is_excluded=0,sync_revision=excluded.sync_revision where github_repositories.sync_revision<=excluded.sync_revision` : "nothing"}`)
    .bind(
      r.id,
      id,
      key,
      r.full_name,
      owner,
      name,
      Number(r.private),
      Number(!!r.archived),
      r.default_branch ?? null,
      r.html_url ?? "https://github.com/" + key,
      r.pushed_at ?? null,
      now,
    );
}
