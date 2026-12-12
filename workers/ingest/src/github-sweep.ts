import { graph, fields, snapshot } from "./github-api";
import type { PR } from "./github-api";
import type { Config } from "./github-store";
interface Sweep {
  phase: "open" | "stale" | "updated";
  window_start: number;
  window_end: number;
  remaining: Array<number>;
  end: number;
  start: number;
  cursor: string | null;
  processed_count: number;
  tag: string;
  revision: number;
}
interface Search {
  search: {
    issueCount: number;
    nodes: Array<PR>;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  };
}
const iso = (seconds: number) => new Date(seconds * 1000).toISOString().replace(".000Z", "Z");
export async function sweep(
  db: D1Database,
  cfg: Config,
  id: number,
  login: string,
  token: string,
  now: string,
  rev: number,
) {
  const producer = "pull-github:" + id;
  const saved = await db
    .prepare("select * from sync_cursors where producer_id=?")
    .bind(producer)
    .first<{ completed_watermark: string | null; in_progress_json: string | null }>();
  const backfill = await db
    .prepare(
      "select max(sync_revision) as rev from github_pending_refreshes where installation_id=? and pr_number=0",
    )
    .bind(id)
    .first<number>("rev");
  const end = Math.floor(Date.parse(now) / 1000);
  let state: Sweep | null = saved?.in_progress_json
    ? await new Response(saved.in_progress_json).json<Sweep>()
    : null;
  if (!state || (backfill !== null && backfill > state.revision)) {
    const start =
      backfill === null && saved?.completed_watermark
        ? Math.floor(Date.parse(saved.completed_watermark) / 1000) - 900
        : end - cfg.initial_backfill_days * 86_400;
    state = {
      phase: "open",
      window_start: Date.UTC(2008, 0, 1) / 1000,
      window_end: end,
      remaining: [],
      start,
      end,
      cursor: null,
      processed_count: 0,
      tag: crypto.randomUUID(),
      revision: rev,
    };
  }
  const save = () =>
    db
      .prepare("insert or replace into sync_cursors values(?,?,?,?)")
      .bind(producer, saved?.completed_watermark ?? null, JSON.stringify(state), now);
  await save().run();
  // Allow up to 240 search results per installation, close to the previous 250.
  for (let page = 0; page < 12; page++) {
    if (state.phase === "stale") {
      const stale = await db
        .prepare(`select p.github_id from github_pull_requests p join github_repositories r using(repo_github_id) join github_installations i using(installation_id)
where i.installation_id=? and i.status='active' and r.is_accessible=1 and r.is_excluded=0 and p.is_accessible=1 and p.state='OPEN' and p.seen_sweep is not ? and p.sync_revision<=?
and not exists(select 1 from github_pending_refreshes q where q.repo_github_id=p.repo_github_id and q.pr_number=p.pr_number and q.installation_id=?)
order by p.github_id limit 50`)
        .bind(id, state.tag, rev, id)
        .all<{ github_id: string }>();
      const ids = stale.results.map((r) => r.github_id);
      if (ids.length) {
        const { data, missing } = await graph<{ nodes: Array<PR | null> }>(
          token,
          `query($ids:[ID!]!){nodes(ids:$ids){... on PullRequest{${fields}}}}`,
          { ids },
          true,
        );
        if (data.nodes.length !== ids.length) {
          throw Error("Partial stale results");
        }
        const writes = data.nodes.flatMap((p, index) => {
          if (!p && missing.has(index)) {
            return [
              db
                .prepare(
                  "update github_pull_requests set is_accessible=0 where github_id=? and sync_revision<=?",
                )
                .bind(ids[index], rev),
            ];
          }
          if (!p || p.id !== ids[index]) {
            throw Error("Unresolved stale PR");
          }
          return snapshot(db, p, id, rev, cfg, state.tag);
        });
        if (ids.length < 50) {
          state.phase = "updated";
        }
        await db.batch([...writes, save()]);
        continue;
      }
      state.phase = "updated";
    }
    const qualifier = state.phase === "open" ? "is:open created" : "updated";
    const visibility = cfg.include_private ? "" : "is:public ";
    const query = `is:pr ${visibility}${cfg.allowed_owners.find((o) => o.login === login.toLowerCase())?.type}:${login} ${qualifier}:${iso(state.window_start)}..${iso(state.window_end)}`;
    // Large pages with nested CI contexts can exceed GitHub's query timeout.
    const {
      data: { search },
    } = await graph<Search>(
      token,
      `query($query:String!,$cursor:String){search(type:ISSUE,query:$query,first:20,after:$cursor){issueCount pageInfo{hasNextPage endCursor} nodes{... on PullRequest{${fields}}}}}`,
      { query, cursor: state.cursor },
    );
    if (search.issueCount > 900) {
      if (state.window_end - state.window_start <= 1) {
        throw Error("Unsplittable GitHub search window");
      }
      state.remaining.push(state.window_end);
      state.window_end = Math.floor((state.window_start + state.window_end) / 2);
      state.cursor = null;
      state.processed_count = 0;
      await save().run();
      continue;
    }
    const writes = search.nodes.flatMap((p) => snapshot(db, p, id, rev, cfg, state.tag));
    state.processed_count += search.nodes.length;
    if (search.pageInfo.hasNextPage) {
      if (!search.pageInfo.endCursor || !search.nodes.length) {
        throw Error("Invalid search cursor");
      }
      state.cursor = search.pageInfo.endCursor;
    } else {
      if (state.processed_count < search.issueCount) {
        throw Error("Truncated search");
      }
      state.cursor = null;
      state.processed_count = 0;
      if (state.remaining.length) {
        state.window_start = state.window_end;
        state.window_end = state.remaining.pop() ?? state.end;
      } else if (state.phase === "open") {
        state.phase = "stale";
        state.window_start = state.start;
        state.window_end = state.end;
      } else {
        // Check again inside the completion batch: a webhook can arrive during GraphQL pagination.
        const pending =
          "exists(select 1 from github_pending_refreshes where installation_id=? and pr_number>0)";
        const results = await db.batch([
          ...writes,
          db
            .prepare(
              `update sync_cursors set completed_watermark=?,in_progress_json=null,updated_at=? where producer_id=? and not ${pending}`,
            )
            .bind(iso(state.end), now, producer, id),
          db
            .prepare(
              `delete from github_pending_refreshes where installation_id=? and pr_number=0 and sync_revision<=? and exists(select 1 from github_installations where installation_id=? and status='active') and not ${pending}`,
            )
            .bind(id, state.revision, id, id),
          db
            .prepare(
              `update github_installations set last_status='in_progress',last_attempt_at=?,last_error=null where installation_id=? and ${pending}`,
            )
            .bind(now, id, id),
          db
            .prepare(
              `update github_installations set last_full_sync_at=?,last_status='ok',last_error=null,last_attempt_at=? where installation_id=? and status='active' and sync_revision<=? and not ${pending}`,
            )
            .bind(iso(state.end), now, id, rev, id),
        ]);
        return results.at(-1)?.meta.changes === 1;
      }
    }
    await db.batch([...writes, save()]);
  }
  await db
    .prepare(
      "update github_installations set last_status='in_progress',last_attempt_at=?,last_error=null where installation_id=?",
    )
    .bind(now, id)
    .run();
  return false;
}
