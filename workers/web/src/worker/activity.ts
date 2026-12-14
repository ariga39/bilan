import {
  attentionReasons,
  attentionPriority,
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
import { desc, sql, eq, and, or, isNull } from "drizzle-orm";
import { readRepoUsage, visibleRepository } from "./repo-usage";
import type { Env } from "./types";
import type { ActivityInput } from "../query/dashboard";
async function activityContext(binding: Env["DB"], input: ActivityInput) {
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
  const githubConfigured =
    owners.length > 0 || (await db.select({ id: i.installationId }).from(i).limit(1)).length > 0;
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
  const recent = or(opened, merged, closed);
  const openInWindow = and(opened, eq(p.state, "OPEN"));
  const feedMatch =
    input.state === "draft"
      ? and(openInWindow, eq(p.isDraft, 1))
      : and(opened, input.state && eq(p.state, input.state.toUpperCase()));
  const visible = and(eq(p.isAccessible, 1), visibleRepository);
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
  const scoped = repo ? eq(from.key, repo.toLowerCase()) : undefined;
  const metrics = {
    merged_count: sql<number>`count(*) filter(where ${merged})`,
    opened_count: sql<number>`count(*) filter(where ${opened})`,
    closed_unmerged_count: sql<number>`count(*) filter(where ${closed} and ${p.mergedAt} is null)`,
    open_now_count: sql<number>`count(*) filter(where ${openInWindow})`,
    merged_additions: sql<
      number | null
    >`case when count(*) filter(where ${merged} and ${p.additions} is null)=0 then sum(${p.additions}) filter(where ${merged}) end`,
    merged_deletions: sql<
      number | null
    >`case when count(*) filter(where ${merged} and ${p.deletions} is null)=0 then sum(${p.deletions}) filter(where ${merged}) end`,
  };
  const statsQuery = db
    .with(from)
    .select({
      total_count: sql<number>`count(*) filter(where ${feedMatch})`,
      ...metrics,
      active_repo_count: sql<number>`count(distinct ${p.repoGithubId}) filter(where ${recent})`,
      github_latest_activity_at: sql<string | null>`max(${p.updatedAt})`,
      github_latest_sync_at: sql<string | null>`max(${p.syncedAt})`,
    })
    .from(p)
    .innerJoin(from, eq(p.githubId, from.id))
    .where(scoped);
  return {
    db,
    from,
    owners,
    githubConfigured,
    complete,
    now,
    start,
    end,
    metrics,
    recent,
    feedMatch,
    openInWindow,
    scoped,
    statsQuery,
  };
}
const classification = {
  is_draft: p.isDraft,
  mergeable: p.mergeable,
  merge_state_status: p.mergeStateStatus,
  review_decision: p.reviewDecision,
  ci_state: p.ciState,
  ci_head_sha: p.ciHeadSha,
  head_sha: p.headSha,
};
export async function readActivityToday(binding: Env["DB"], timezone: string) {
  const { db, from, githubConfigured, complete, statsQuery, openInWindow } = await activityContext(
    binding,
    {
      window: "today",
      timezone,
    },
  );
  if (!githubConfigured) {
    return null;
  }
  const [stats] = await statsQuery;
  if (!stats) {
    throw Error("Missing activity summary");
  }
  const live = await db
    .with(from)
    .select(classification)
    .from(p)
    .innerJoin(from, eq(p.githubId, from.id))
    .where(openInWindow);
  return {
    merged_today: stats.merged_count,
    opened_today: stats.opened_count,
    attention_count: live.filter((pr) => attentionReasons(pr).length).length,
    active_repos_today: stats.active_repo_count,
    coverage_complete: complete,
    synced_at: stats.github_latest_sync_at,
  };
}
export async function readActivity(binding: Env["DB"], input: ActivityInput) {
  const { window, timezone, repo } = input;
  const {
    db,
    from,
    owners,
    githubConfigured,
    complete,
    now,
    start,
    end,
    metrics,
    recent,
    feedMatch,
    openInWindow,
    scoped,
    statsQuery,
  } = await activityContext(binding, input);
  const [stats] = await statsQuery;
  const open = await db
    .with(from)
    .select({
      github_id: p.githubId,
      repo_key: from.key,
      pr_number: p.prNumber,
      title: p.title,
      html_url: p.htmlUrl,
      head_ref: p.headRef,
      is_draft: p.isDraft,
      author_login: p.authorLogin,
      additions: p.additions,
      deletions: p.deletions,
      updated_at: p.updatedAt,
      mergeable: p.mergeable,
      merge_state_status: p.mergeStateStatus,
      review_decision: p.reviewDecision,
      ci_state: p.ciState,
      ci_head_sha: p.ciHeadSha,
      head_sha: p.headSha,
      failed_checks_json: p.failedChecksJson,
    })
    .from(p)
    .innerJoin(from, eq(p.githubId, from.id))
    .where(openInWindow)
    .orderBy(desc(p.updatedAt), p.githubId);
  const byRepo = new Map<string, number>();
  const classified = open.map(({ failed_checks_json, ...pr }) => {
    const checks: unknown = failed_checks_json ? JSON.parse(failed_checks_json) : [];
    return {
      ...pr,
      failed_checks: Array.isArray(checks)
        ? checks.filter((name): name is string => typeof name === "string")
        : [],
      reasons: attentionReasons(pr),
    };
  });
  for (const pr of classified) {
    if (pr.reasons.length) {
      byRepo.set(pr.repo_key, (byRepo.get(pr.repo_key) ?? 0) + 1);
    }
  }
  const queue = classified.filter((pr) => !repo || pr.repo_key === repo.toLowerCase());
  const actionable = attentionPriority.flatMap((reason) =>
    queue.filter((pr) => pr.reasons[0] === reason),
  );
  const pending = queue.filter((pr) => !pr.reasons.length);
  const report = await db
    .with(from)
    .select({
      repo_key: r.repoKey,
      full_name: r.fullName,
      html_url: r.htmlUrl,
      is_private: r.isPrivate,
      github: { ...metrics, latest_activity_at: sql<string>`max(${p.updatedAt})` },
    })
    .from(p)
    .innerJoin(from, eq(p.githubId, from.id))
    .innerJoin(r, eq(p.repoGithubId, r.repoGithubId))
    .where(recent)
    .groupBy(r.repoGithubId)
    .orderBy(desc(metrics.merged_count), desc(metrics.open_now_count), r.repoKey);
  const { named, latest, unattributed_usage, reconciliation, attributed } = await readRepoUsage(
    db,
    start,
    end,
    now,
    githubConfigured ? new Set(owners.map((o) => o.owner_login)) : undefined,
    repo,
  );
  const githubRows = report.map(({ github, ...metadata }) => ({
    ...metadata,
    usage: named.get(metadata.repo_key) ?? null,
    github: {
      ...github,
      attention_count: byRepo.get(metadata.repo_key) ?? 0,
      additions_complete:
        github.merged_count === 0 ||
        (github.merged_additions !== null && github.merged_deletions !== null),
    },
  }));
  const seen = new Set(githubRows.map((row) => row.repo_key));
  const repos = [
    ...githubRows,
    ...Array.from(named)
      .filter(([key]) => !seen.has(key))
      .map(([repo_key, usage]) => ({
        repo_key,
        full_name: repo_key.replace(/^masked:/u, ""),
        html_url: null,
        is_private: repo_key.startsWith("masked:"),
        github: null,
        usage,
      })),
  ];
  const feed = await db
    .with(from)
    .select({
      github_id: p.githubId,
      repo_key: from.key,
      pr_number: p.prNumber,
      title: p.title,
      html_url: p.htmlUrl,
      state: p.state,
      is_draft: p.isDraft,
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
    .where(and(feedMatch, scoped))
    .orderBy(desc(p.createdAt), p.githubId)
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
      repo_usage_latest_bucket_at: latest,
    },
    repos,
    unattributed_usage,
    reconciliation,
    attention: { actionable, pending_count: pending.length, pending },
    kpis: {
      attention_count: actionable.length,
      ...counts,
      attributed_estimated_usd: attributed?.estimated_usd ?? null,
      attributed_valuation_status: attributed?.valuation_status ?? null,
      additions_complete:
        counts.merged_count === 0 ||
        (counts.merged_additions !== null && counts.merged_deletions !== null),
    },
    total_count,
    feed,
  };
}
export type ActivitySummary = Awaited<ReturnType<typeof readActivity>>;
