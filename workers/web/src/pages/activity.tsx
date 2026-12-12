import { useState } from "react";
import { Card, SelectPills, TimezoneSelect, cn } from "@bilan/ui";
import { GitMerge, GitPullRequest, GitPullRequestClosed, ExternalLink } from "lucide-react";
import type { ActivitySummary } from "../worker/activity";
function Diff({ added, deleted }: { added: number | null; deleted: number | null }) {
  return (
    <span className="inline-flex gap-2 font-mono text-xs tabular-nums">
      <span className="text-emerald-300">
        {added === null ? "—" : "+" + added.toLocaleString()}
      </span>
      <span className="text-rose-300">
        {deleted === null ? "—" : "−" + deleted.toLocaleString()}
      </span>
    </span>
  );
}
export function Activity({
  data,
  repo,
  changeWindow,
  changeTimezone,
  clearRepo,
}: {
  data: ActivitySummary;
  repo: string | undefined;
  changeWindow: (w: string) => void;
  changeTimezone: (tz: string) => void;
  clearRepo: () => void;
}) {
  const [filter, setFilter] = useState("All");
  const { kpis: k, sync_coverage: coverage } = data;
  const rows = data.feed.filter(
    (p) =>
      filter === "All" ||
      (filter === "Opened"
        ? p.created_at >= data.range_start && p.created_at < data.range_end
        : p.state === filter.toUpperCase()),
  );
  const date = new Intl.DateTimeFormat("en", {
    timeZone: data.timezone,
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-starlight-parchment">GitHub Activity</h2>
        <div className="flex flex-wrap items-center gap-2">
          {repo && (
            <button
              type="button"
              className="rounded-full border px-3 py-1 text-xs break-all"
              onClick={clearRepo}
            >
              {repo} ×
            </button>
          )}
          <SelectPills
            label="Activity window"
            values={[{ value: "today", label: "Today" }, "7d", "30d"]}
            current={data.window}
            onChange={changeWindow}
          />
          <TimezoneSelect
            id="activity-timezone"
            timezone={data.timezone}
            onChange={changeTimezone}
          />
        </div>
      </div>
      {!coverage.complete && (
        <p
          role="status"
          className="rounded-xl border border-amber-300/30 bg-amber-300/5 px-4 py-3 text-sm text-amber-200"
        >
          Sync incomplete ·{" "}
          {coverage.owners.length
            ? coverage.owners
                .map(
                  (o) =>
                    o.owner_login +
                    " (" +
                    (o.status === "active"
                      ? o.last_status === "ok"
                        ? "last sync " +
                          (o.last_full_sync_at
                            ? date.format(new Date(o.last_full_sync_at))
                            : "unknown")
                        : (o.last_status ?? "waiting")
                      : o.status) +
                    ")",
                )
                .join(", ")
            : "No GitHub owners configured"}
        </p>
      )}
      {data.bucket_attribution_note && (
        <p className="text-xs text-muted-foreground">{data.bucket_attribution_note}</p>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {(
          [
            ["Merged PRs", k.merged_count],
            ["Opened PRs", k.opened_count],
            ["Open now", k.open_now_count],
            ["Active repos", k.active_repo_count],
          ] as const
        ).map(([label, value]) => (
          <Card key={label} className="gap-2 p-4">
            <h3 className="text-xs text-muted-foreground">{label}</h3>
            <div className="flex flex-wrap items-baseline gap-2">
              <strong className="text-2xl text-starlight-star tabular-nums">
                {!coverage.complete && !value ? "—" : value}
              </strong>
              {label === "Merged PRs" && value > 0 && (
                <Diff added={k.merged_additions} deleted={k.merged_deletions} />
              )}
            </div>
          </Card>
        ))}
      </div>
      <Card className="gap-0 overflow-hidden py-0">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <h3 className="font-semibold">PR Activity Feed</h3>
          <SelectPills
            label="PR state"
            values={["All", "Merged", "Opened", "Open", "Closed"]}
            current={filter}
            onChange={setFilter}
          />
        </div>
        {data.total_count > data.feed.length && (
          <p className="px-4 pb-3 text-xs text-muted-foreground">
            Filtering the latest {data.feed.length} of {data.total_count} PRs
          </p>
        )}
        <ul>
          {rows.map((p) => {
            const merged = p.state === "MERGED",
              closed = p.state === "CLOSED",
              Icon = merged ? GitMerge : closed ? GitPullRequestClosed : GitPullRequest;
            const at = p.merged_at ?? p.closed_at ?? p.updated_at;
            return (
              <li
                key={p.github_id}
                className="flex items-start gap-3 border-t border-starlight-gold/15 px-4 py-4"
              >
                <Icon
                  aria-label={p.state}
                  className={cn(
                    "mt-1 size-4 shrink-0",
                    merged ? "text-violet-300" : closed ? "text-rose-300" : "text-emerald-300",
                  )}
                />
                <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <a
                      className="text-sm font-semibold wrap-anywhere hover:underline"
                      href={p.html_url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {p.title} <ExternalLink className="inline size-3 opacity-60" />
                    </a>
                    <p className="mt-1 text-xs wrap-anywhere text-muted-foreground">
                      {p.repo_key} #{p.pr_number} · {p.state.toLowerCase()}
                      {p.author_login && " · @" + p.author_login}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                    <Diff added={p.additions} deleted={p.deletions} />
                    <time dateTime={at}>{date.format(new Date(at))}</time>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        {!rows.length && (
          <p className="border-t p-6 text-center text-sm text-muted-foreground">
            No matching pull requests.
          </p>
        )}
      </Card>
    </>
  );
}
