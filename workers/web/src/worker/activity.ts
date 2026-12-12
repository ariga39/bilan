import {
  localDateInTimeZone,
  localMidnightUtc,
  HOUR_MS,
  rollingHourRangeUtc,
  utcSecondIso,
  bucketAttributionForHourlyRange,
} from "@bilan/shared";
import {
  createDb,
  githubPullRequests as p,
  githubRepositories as r,
  githubConfiguredOwners as c,
  githubInstallations as i,
} from "@bilan/shared/db";
import type { SQLWrapper } from "drizzle-orm";
import { sql, eq, and, or, isNull } from "drizzle-orm";
import type { Env } from "./types";
export async function readActivity(
  binding: Env["DB"],
  input: { timezone: string; window: string; repo?: string | undefined },
) {
  const db = createDb(binding),
    now = new Date();
  const owners = await db
    .select({
      owner_login: c.ownerLogin,
      owner_type: c.ownerType,
      status: sql<string>`coalesce(${i.status},'not_installed')`,
      last_full_sync_at: i.lastFullSyncAt,
      last_status: i.lastStatus,
      last_error: i.lastError,
    })
    .from(c)
    .leftJoin(
      i,
      and(
        eq(c.ownerLogin, i.ownerLogin),
        eq(c.ownerType, i.ownerType),
        or(isNull(c.expectedInstallId), eq(c.expectedInstallId, i.installationId)),
        sql`${i.installationId}=(select installation_id from github_installations where owner_login=${c.ownerLogin} and (expected_install_id is null or installation_id=expected_install_id) order by status='active' desc,updated_at desc limit 1)`,
      ),
    );
  const complete =
    owners.length > 0 &&
    owners.every(
      (o) =>
        o.status === "active" &&
        o.last_status === "ok" &&
        o.last_full_sync_at &&
        now.getTime() - Date.parse(o.last_full_sync_at) <= 3_600_000,
    );
  const { window, timezone, repo } = input;
  const local = new Date(localDateInTimeZone(now.toISOString(), timezone));
  const midnight = localMidnightUtc(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate() - (window === "today" ? 0 : window === "7d" ? 6 : 29),
    timezone,
  );
  const start = utcSecondIso(new Date(Math.ceil(midnight / HOUR_MS) * HOUR_MS));
  const { end } = rollingHourRangeUtc(now, 1);
  const within = (col: SQLWrapper) => sql`(${col}>=${start} and ${col}<${end})`;
  const opened = within(p.createdAt),
    merged = within(p.mergedAt),
    closed = within(p.closedAt);
  const recent = or(opened, merged, closed, within(p.updatedAt));
  const visible = and(
    eq(p.isAccessible, 1),
    eq(r.isAccessible, 1),
    eq(r.isExcluded, 0),
    eq(i.status, "active"),
    eq(i.ownerLogin, r.owner),
    eq(i.ownerType, c.ownerType),
    or(isNull(c.expectedInstallId), eq(c.expectedInstallId, i.installationId)),
    repo ? eq(r.repoKey, repo.toLowerCase()) : undefined,
  );
  const from = db
    .$with("visible")
    .as(
      db
        .select({ id: p.githubId, key: r.repoKey })
        .from(p)
        .innerJoin(r, eq(p.repoGithubId, r.repoGithubId))
        .innerJoin(i, eq(i.installationId, r.installationId))
        .innerJoin(c, eq(c.ownerLogin, i.ownerLogin))
        .where(visible),
    );
  const [stats] = await db
    .with(from)
    .select({
      total_count: sql<number>`count(*) filter(where ${recent})`,
      merged_count: sql<number>`count(*) filter(where ${merged})`,
      opened_count: sql<number>`count(*) filter(where ${opened})`,
      closed_unmerged_count: sql<number>`count(*) filter(where ${closed} and ${p.mergedAt} is null)`,
      open_now_count: sql<number>`count(*) filter(where ${p.state}='OPEN')`,
      active_repo_count: sql<number>`count(distinct ${p.repoGithubId}) filter(where ${recent})`,
      merged_additions: sql<
        number | null
      >`case when count(*) filter(where ${merged} and ${p.additions} is null)=0 then sum(${p.additions}) filter(where ${merged}) end`,
      merged_deletions: sql<
        number | null
      >`case when count(*) filter(where ${merged} and ${p.deletions} is null)=0 then sum(${p.deletions}) filter(where ${merged}) end`,
      github_latest_activity_at: sql<string | null>`max(${p.updatedAt})`,
      github_latest_sync_at: sql<string | null>`max(${p.syncedAt})`,
    })
    .from(p)
    .innerJoin(from, eq(p.githubId, from.id));
  const feed = await db
    .with(from)
    .select({
      github_id: p.githubId,
      repo_key: from.key,
      pr_number: p.prNumber,
      title: p.title,
      html_url: p.htmlUrl,
      state: p.state,
      author_login: p.authorLogin,
      author_github_id: p.authorGithubId,
      author_is_bot: p.authorIsBot,
      additions: p.additions,
      deletions: p.deletions,
      created_at: p.createdAt,
      updated_at: p.updatedAt,
      merged_at: p.mergedAt,
      closed_at: p.closedAt,
    })
    .from(p)
    .innerJoin(from, eq(p.githubId, from.id))
    .where(recent)
    .orderBy(sql`coalesce(${p.mergedAt},${p.closedAt},${p.updatedAt}) desc`, p.githubId)
    .limit(100);
  if (!stats) {
    throw Error("Missing activity summary");
  }
  const { total_count, github_latest_activity_at, github_latest_sync_at, ...counts } = stats;
  return {
    window,
    timezone,
    range_start: start,
    range_end: end,
    ...bucketAttributionForHourlyRange(timezone, { start, end }),
    generated_at: now.toISOString(),
    sync_coverage: { complete, owners },
    freshness: {
      github_latest_activity_at,
      github_latest_sync_at,
      repo_usage_latest_bucket_at: null,
    },
    kpis: {
      ...counts,
      additions_complete:
        counts.merged_count === 0 ||
        (counts.merged_additions !== null && counts.merged_deletions !== null),
    },
    total_count,
    feed,
  };
}
export type ActivitySummary = Awaited<ReturnType<typeof readActivity>>;
