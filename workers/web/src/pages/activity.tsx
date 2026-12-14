import { useState } from "react";
import { inputIncludingCache, prStates } from "@bilan/shared";
import type { PRStateFilter } from "@bilan/shared";
import { subscriptionPlugin } from "../plugins";
import { formatCompactNumber, Card, formatAge, SelectPills, TimezoneSelect, cn } from "@bilan/ui";
import { GitMerge, GitPullRequest, GitPullRequestClosed, ExternalLink, Lock } from "lucide-react";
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
type OpenPR = ActivitySummary["attention"]["pending"][number];
function badges(pr: OpenPR) {
  const labels = {
    merge_conflict: "Conflict",
    ci_failed: pr.failed_checks.length ? "CI failed: " + pr.failed_checks.join(", ") : "CI failed",
    changes_requested: "Changes requested",
    ready_to_merge: "Ready to merge",
  };
  if (pr.reasons.length) {
    return pr.reasons.map((reason) => labels[reason]);
  }
  const statuses: Array<string> = [];
  if (pr.is_draft) {
    statuses.push("Draft");
  }
  if (pr.ci_state === "PENDING" || !pr.head_sha || pr.ci_head_sha !== pr.head_sha) {
    statuses.push("Checks pending");
  }
  if (pr.merge_state_status === "BLOCKED") {
    statuses.push("Blocked");
  }
  if (pr.merge_state_status === "BEHIND") {
    statuses.push("Behind");
  }
  if (pr.review_decision === "REVIEW_REQUIRED") {
    statuses.push("Review required");
  }
  return statuses.length ? statuses : ["Pending"];
}
function OpenList({
  prs,
  now,
  date,
}: {
  prs: Array<OpenPR>;
  now: string;
  date: Intl.DateTimeFormat;
}) {
  return (
    <ul>
      {prs.map((pr) => (
        <li
          key={pr.github_id}
          className="flex flex-wrap items-center justify-between gap-3 border-t border-starlight-gold/15 p-4"
        >
          <div className="min-w-0 flex-1 basis-64 wrap-anywhere">
            <p className="text-xs text-muted-foreground">
              {pr.repo_key} #{pr.pr_number} · <code>{pr.head_ref}</code>
            </p>
            <a
              href={pr.html_url}
              target="_blank"
              rel="noreferrer"
              className="text-sm font-semibold hover:underline"
            >
              {pr.title} <ExternalLink className="inline size-3 opacity-60" />
            </a>
            <div className="mt-2 flex flex-wrap gap-1">
              {badges(pr).map((label) => (
                <span
                  key={label}
                  className={cn(
                    "rounded-md px-2 py-1 text-xs",
                    !pr.reasons.length
                      ? "bg-muted text-muted-foreground"
                      : pr.reasons.includes("ready_to_merge")
                        ? "bg-emerald-300/10 text-emerald-300"
                        : "bg-amber-300/10 text-amber-200",
                  )}
                >
                  {label}
                </span>
              ))}
            </div>
          </div>
          <div className="flex gap-4 text-xs text-muted-foreground">
            <Diff added={pr.additions} deleted={pr.deletions} />
            <time dateTime={pr.updated_at} title={date.format(new Date(pr.updated_at))}>
              {formatAge((Date.parse(now) - Date.parse(pr.updated_at)) / 1000)}
            </time>
          </div>
        </li>
      ))}
    </ul>
  );
}
export function Activity({
  data,
  repo,
  state,
  changeState,
  changeWindow,
  changeTimezone,
  changeRepo,
}: {
  data: ActivitySummary;
  repo: string | undefined;
  state: PRStateFilter | undefined;
  changeState: (state?: PRStateFilter) => void;
  changeWindow: (w: string) => void;
  changeTimezone: (tz: string) => void;
  changeRepo: (repo?: string) => void;
}) {
  const [grouped, setGrouped] = useState(false);
  const { attention, kpis: k, sync_coverage: coverage } = data;
  const groups = new Map<string, ActivitySummary["feed"]>();
  for (const pr of data.feed) {
    const key = grouped ? pr.repo_key : "";
    const rows = groups.get(key);
    if (rows) {
      rows.push(pr);
    } else {
      groups.set(key, [pr]);
    }
  }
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
              onClick={() => changeRepo()}
            >
              {repo.replace(/^masked:/u, "")} ×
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
            ["Needs Attention", k.attention_count],
            ["Active Repos", k.active_repo_count],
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
            {label === "Active Repos" && (
              <div className="text-xs text-muted-foreground">
                Est. API value{" "}
                <Estimate
                  amount={k.attributed_estimated_usd}
                  status={k.attributed_valuation_status}
                />
              </div>
            )}
          </Card>
        ))}
      </div>
      <Card
        role="region"
        aria-labelledby="new-pr-title"
        className="min-w-0 gap-0 overflow-hidden py-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <h3 id="new-pr-title" className="font-semibold">
              New PRs
            </h3>
            <p className="text-xs text-muted-foreground">
              Newest first ·{" "}
              {data.total_count > data.feed.length
                ? `Showing ${data.feed.length} of ${data.total_count}`
                : `${data.total_count} shown`}
            </p>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <SelectPills<PRStateFilter | "all">
              label="PR state"
              values={[
                { value: "all", label: "All" },
                ...prStates.map((value) => ({
                  value,
                  label: value.charAt(0).toUpperCase() + value.slice(1),
                })),
              ]}
              current={state ?? "all"}
              onChange={(value) => changeState(value === "all" ? undefined : value)}
            />
            <select
              aria-label="Repository"
              value={repo ?? ""}
              onChange={(event) => changeRepo(event.target.value || undefined)}
              className="h-8 max-w-full min-w-0 rounded-lg border border-starlight-gold/30 bg-starlight-night px-2 text-xs sm:max-w-56"
            >
              <option value="">All repositories</option>
              {data.repos.map((r) => (
                <option key={r.repo_key} value={r.repo_key}>
                  {r.full_name}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-pressed={grouped}
              onClick={() => setGrouped(!grouped)}
              className="h-8 rounded-lg border border-starlight-gold/30 px-3 text-xs hover:bg-muted aria-pressed:bg-starlight-gold/15 aria-pressed:text-starlight-star"
            >
              Group by repo
            </button>
          </div>
        </div>
        <div className="max-h-[65vh] overflow-y-auto">
          {Array.from(groups, ([key, rows]) => (
            <div key={key} role={key ? "group" : undefined} aria-label={key || undefined}>
              {key && (
                <h4 className="sticky top-0 flex justify-between gap-2 border-t bg-starlight-night px-4 py-2 text-sm font-medium wrap-anywhere text-starlight-star">
                  {key}
                  <span className="text-xs text-muted-foreground">{rows.length}</span>
                </h4>
              )}
              <ul>
                {rows.map((p) => {
                  const merged = p.state === "MERGED",
                    closed = p.state === "CLOSED",
                    Icon = merged ? GitMerge : closed ? GitPullRequestClosed : GitPullRequest;
                  const at = p.created_at;
                  const draft = p.state === "OPEN" && p.is_draft === 1;
                  return (
                    <li
                      key={p.github_id}
                      className="flex items-start gap-3 border-t border-starlight-gold/15 px-4 py-4"
                    >
                      <Icon
                        aria-label={p.state}
                        className={cn(
                          "mt-1 size-4 shrink-0",
                          merged
                            ? "text-violet-300"
                            : closed
                              ? "text-rose-300"
                              : "text-emerald-300",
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
                            {p.repo_key} #{p.pr_number} · {draft ? "draft" : p.state.toLowerCase()}
                            {p.author_login && " · @" + p.author_login}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                          <Diff added={p.additions} deleted={p.deletions} />
                          <time dateTime={at} title="Created">
                            {date.format(new Date(at))}
                          </time>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
        {!data.feed.length && (
          <p className="border-t p-6 text-center text-sm text-muted-foreground">
            {coverage.complete
              ? "No matching PRs opened in this period."
              : "No matching PRs loaded yet."}
          </p>
        )}
      </Card>
      <Card className="gap-0 py-0">
        <details>
          <summary className="cursor-pointer p-4 font-semibold">
            Needs Attention Queue (
            {!coverage.complete && !attention.actionable.length ? "—" : attention.actionable.length}
            )
          </summary>
          {!attention.actionable.length && (
            <p className="p-4 text-sm">
              {coverage.complete
                ? "No new PRs need attention in this period."
                : "Partial coverage · More open PRs may need attention."}
            </p>
          )}
          <OpenList prs={attention.actionable} now={data.generated_at} date={date} />
          {attention.pending_count > 0 && (
            <details className="border-t">
              <summary className="cursor-pointer p-4 text-sm text-muted-foreground">
                Pending &amp; Drafts ({attention.pending_count})
              </summary>
              <OpenList prs={attention.pending} now={data.generated_at} date={date} />
            </details>
          )}
        </details>
      </Card>
      <RepoReport
        data={data}
        selected={repo?.toLowerCase()}
        changeRepo={changeRepo}
        date={date}
        complete={coverage.complete}
      />
    </>
  );
}
type Source = ActivitySummary["unattributed_usage"][number];
function Estimate({
  amount,
  status,
}: {
  amount: number | null;
  status: Source["valuation_status"] | null;
}) {
  if (amount === null) {
    return "—";
  }
  const partial = status === "partial";
  return (
    <span className="inline-flex flex-wrap items-center gap-1 tabular-nums">
      <span className="text-starlight-star">
        {partial ? "≥" : ""}${amount.toFixed(2)}
      </span>
      {partial && (
        <span className="rounded bg-amber-300/10 px-1 text-xs text-amber-200">partial</span>
      )}
    </span>
  );
}
function sourceName(source: string) {
  return source === "agy" ? "Antigravity" : source === "codex" ? "Codex" : source;
}
function UsagePill({ item }: { item: Omit<Source, "repo_key" | "repo_match_kind"> }) {
  const input = inputIncludingCache(
    item.input_tokens,
    item.cached_tokens,
    subscriptionPlugin(item.source)?.usage.tokenAccounting,
  );
  const tokens =
    input === null || item.output_tokens === null
      ? "—"
      : formatCompactNumber(input + item.output_tokens);
  return (
    <span
      title={item.accounting_basis}
      className="rounded-lg bg-muted px-2 py-1 text-xs tabular-nums"
    >
      {sourceName(item.source)} · {item.unit_count} {item.unit_kind}
      {item.unit_count === 1 ? "" : "s"} · {tokens} tok
      {item.is_partial && <span className="ml-1 text-amber-200">partial</span>}
    </span>
  );
}
const columns = [
  ["repo_key", "Repository"],
  ["estimated_usd", "Est. API Value"],
  ["merged_count", "Merged"],
  ["opened_count", "Opened"],
  ["open_now_count", "Open"],
  ["attention_count", "Attention"],
  ["merged_additions", "+A"],
  ["merged_deletions", "−D"],
  ["latest_activity_at", "Latest activity"],
] as const;
type Column = (typeof columns)[number][0];
function percentage(value: number | null) {
  return value === null
    ? "Unavailable"
    : value.toLocaleString("en", { maximumFractionDigits: 1 }) + "%";
}
function Coverage({ data }: { data: ActivitySummary }) {
  const labels = new Map([
    ["__local__", "Local (no remote)"],
    ["__excluded__", "Excluded repos"],
    ["__unattributed__", "Unattributed"],
  ]);
  return (
    <section
      aria-labelledby="coverage-heading"
      className="border-t border-starlight-gold/20 bg-muted/20 p-4 text-xs tabular-nums"
    >
      <h4 id="coverage-heading" className="text-sm font-semibold">
        Coverage &amp; Unattributed
      </h4>
      <div className="my-4 grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <h5 className="font-medium text-starlight-star">Local attribution share</h5>
          {data.reconciliation.map(
            ({ source, accounting_basis, unit_kind, local_attribution_share: local }) => (
              <div key={[source, accounting_basis, unit_kind].join("/")}>
                <p>
                  Named repos · {percentage(local.unit_share_pct)} of local {sourceName(source)}{" "}
                  {unit_kind}s
                </p>
                <p className="text-muted-foreground">
                  {local.named_units} of {local.total_local_units} {unit_kind}s · Input tokens{" "}
                  {percentage(local.token_share_pct)}
                </p>
              </div>
            ),
          )}
        </div>
        <div className="space-y-2">
          <h5 className="font-medium text-starlight-star">Client vs gateway fleet comparison</h5>
          {data.reconciliation.map(
            ({
              source,
              accounting_basis,
              unit_kind,
              client_vs_gateway_fleet_comparison: fleet,
            }) => (
              <div key={[source, accounting_basis, unit_kind].join("/")}>
                <p>
                  {sourceName(source)} · {percentage(fleet.unit_ratio_pct)}
                  {fleet.status === "ok" &&
                    ` by unit · Input tokens ${percentage(fleet.token_ratio_pct)}`}
                </p>
                <p className="text-muted-foreground">{fleet.scope_note}</p>
              </div>
            ),
          )}
        </div>
      </div>
      {data.unattributed_usage.map((item) => (
        <div
          key={[item.repo_key, item.source, item.accounting_basis, item.unit_kind].join("/")}
          className="flex flex-wrap items-center gap-2 border-t border-starlight-gold/15 py-2"
        >
          <span className="w-36">{labels.get(item.repo_key)}</span>
          <UsagePill item={item} />
          <span className="ml-auto">
            <Estimate amount={item.estimated_usd} status={item.valuation_status} />
          </span>
        </div>
      ))}
    </section>
  );
}
function RepoReport({
  data,
  selected,
  changeRepo,
  date,
  complete,
}: {
  data: ActivitySummary;
  selected: string | undefined;
  changeRepo: (repo?: string) => void;
  date: Intl.DateTimeFormat;
  complete: boolean;
}) {
  const rows = data.repos;
  const [sort, setSort] = useState<{ key: Column; asc: boolean }>({
    key: "merged_count",
    asc: false,
  });
  const cell = (row: ActivitySummary["repos"][number]) =>
    sort.key === "repo_key"
      ? row.full_name
      : sort.key === "estimated_usd"
        ? (row.usage?.estimated_usd ?? null)
        : (row.github?.[sort.key] ?? null);
  const sorted = [...rows].sort((a, b) => {
    const x = cell(a),
      y = cell(b);
    if (x === y) {
      return 0;
    }
    if (x === null) {
      return 1;
    }
    if (y === null) {
      return -1;
    }
    return (x < y ? -1 : 1) * (sort.asc ? 1 : -1);
  });
  const count = (n: number | undefined) => (n === undefined || (!complete && !n) ? "—" : n);
  return (
    <Card className="min-w-0 gap-0 overflow-hidden py-0">
      <h3 className="p-4 font-semibold" id="repo-report">
        GitHub Repo Report
      </h3>
      <div className="overflow-x-auto">
        <table
          aria-labelledby="repo-report"
          className="w-full text-right text-sm whitespace-nowrap tabular-nums"
        >
          <thead className="text-xs text-muted-foreground">
            <tr>
              {columns.map(([key, label]) => {
                const active = sort.key === key;
                return (
                  <th
                    key={key}
                    scope="col"
                    className="first:text-left"
                    aria-sort={active ? (sort.asc ? "ascending" : "descending") : undefined}
                  >
                    <button
                      type="button"
                      className="cursor-pointer px-3 py-2 hover:text-foreground"
                      aria-label={"Sort by " + label}
                      onClick={() => setSort({ key, asc: active ? !sort.asc : key === "repo_key" })}
                    >
                      {label}
                      {active ? (sort.asc ? " ↑" : " ↓") : ""}
                    </button>
                  </th>
                );
              })}
              <th scope="col" className="px-3 text-left">
                AI Usage
              </th>
            </tr>
          </thead>
          <tbody>
            {sorted.map(({ repo_key, full_name, is_private, github: g, usage }) => {
              const active = selected === repo_key;
              return (
                <tr
                  key={repo_key}
                  onClick={() => changeRepo(active ? undefined : repo_key)}
                  className={cn(
                    "cursor-pointer border-t border-starlight-gold/15 hover:bg-muted/50 [&>td]:px-3 [&>td]:py-3",
                    active && "bg-starlight-gold/10 text-starlight-star",
                  )}
                >
                  <th scope="row" className="px-3 text-left font-medium">
                    <button
                      type="button"
                      className="cursor-pointer hover:underline"
                      aria-pressed={active}
                    >
                      {full_name}
                      {is_private ? (
                        <Lock
                          role="img"
                          aria-label="Private repository"
                          className="ml-1 inline size-3 text-muted-foreground"
                        />
                      ) : null}
                    </button>
                  </th>
                  <td>
                    {usage ? (
                      <Estimate amount={usage.estimated_usd} status={usage.valuation_status} />
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>{count(g?.merged_count)}</td>
                  <td>{count(g?.opened_count)}</td>
                  <td>{count(g?.open_now_count)}</td>
                  <td>{count(g?.attention_count)}</td>
                  <td className="text-emerald-300">
                    {!g || g.merged_additions === null ? "—" : "+" + g.merged_additions}
                  </td>
                  <td className="text-rose-300">
                    {!g || g.merged_deletions === null ? "—" : "−" + g.merged_deletions}
                  </td>
                  <td className="text-xs text-muted-foreground">
                    {g ? date.format(new Date(g.latest_activity_at)) : "—"}
                  </td>
                  <td className="text-left">
                    {usage ? (
                      <div className="flex flex-col items-start gap-1">
                        {usage.by_source.map((item) => (
                          <UsagePill
                            key={[item.source, item.accounting_basis, item.unit_kind].join("/")}
                            item={item}
                          />
                        ))}
                      </div>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <p className="p-4 text-sm text-muted-foreground">No repositories to show.</p>
      )}
      {data.reconciliation.length > 0 && <Coverage data={data} />}
    </Card>
  );
}
