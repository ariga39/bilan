import {
  anonymizeUsageAccounts,
  buildDashboardAccountLabels,
  dashboardQuotaSubjects,
} from "@bilan/shared";
import type {
  BalanceHistoryResponse,
  OverviewResponse,
  QuotaResponse,
  QuotaSource,
  UsageRangeResponse,
} from "@bilan/shared";
import { balanceSnapshots, createDb, quotaObservations, usageBuckets } from "@bilan/shared/db";
import type { D1Database } from "@cloudflare/workers-types";
import { and, eq, gt, notInArray, or } from "drizzle-orm";

const UNATTRIBUTED = ["default", "unattributed"];

export async function dashboardAccountLabels(db: D1Database, source?: QuotaSource) {
  const database = createDb(db);
  const quotaAndUsage = database
    .select({ source: quotaObservations.source, account: quotaObservations.account })
    .from(quotaObservations)
    .where(source === undefined ? undefined : eq(quotaObservations.source, source))
    .union(
      database
        .select({ source: usageBuckets.source, account: usageBuckets.account })
        .from(usageBuckets)
        .where(
          and(
            source === undefined ? undefined : eq(usageBuckets.source, source),
            gt(usageBuckets.unitCount, 0),
            or(
              eq(usageBuckets.source, "agy"),
              and(eq(usageBuckets.source, "codex"), notInArray(usageBuckets.account, UNATTRIBUTED)),
            ),
          ),
        ),
    );
  const accounts = await (source === undefined
    ? quotaAndUsage.union(
        database
          .select({ source: balanceSnapshots.provider, account: balanceSnapshots.account })
          .from(balanceSnapshots),
      )
    : quotaAndUsage);
  // Historical unattributed Codex quota rows follow already numbered accounts.
  const legacy = (row: { source: string; account: string }) =>
    Number(row.source === "codex" && UNATTRIBUTED.includes(row.account));
  accounts.sort(
    (a, b) =>
      a.source.localeCompare(b.source) ||
      legacy(a) - legacy(b) ||
      a.account.localeCompare(b.account),
  );
  return buildDashboardAccountLabels(accounts);
}

export function projectQuotaOverview(
  quota: QuotaResponse,
  now: Date,
  labels: ReadonlyMap<string, string>,
): QuotaResponse {
  return { ...quota, subjects: dashboardQuotaSubjects(quota.subjects, now, labels) };
}

export function projectOverview(
  overview: OverviewResponse,
  now: Date,
  labels: ReadonlyMap<string, string>,
): OverviewResponse {
  const balances = anonymizeUsageAccounts(
    overview.balances.map((balance) => ({ source: balance.provider, ...balance })),
    labels,
  );
  return {
    ...overview,
    balances: balances.map(({ source: _source, ...balance }) => balance),
    usage: { ...overview.usage, rows: anonymizeUsageAccounts(overview.usage.rows, labels) },
    quotas: projectQuotaOverview(overview.quotas, now, labels),
  };
}

export function projectUsageRange(
  range: UsageRangeResponse,
  labels: ReadonlyMap<string, string>,
): UsageRangeResponse {
  return {
    ...range,
    rows: anonymizeUsageAccounts(range.rows, labels),
    series: anonymizeUsageAccounts(range.series, labels),
  };
}

export function projectBalanceHistory(
  history: BalanceHistoryResponse,
  labels: ReadonlyMap<string, string>,
): BalanceHistoryResponse {
  const series = anonymizeUsageAccounts(
    history.series.map((item) => ({ source: history.provider, ...item })),
    labels,
  );
  return { ...history, series: series.map(({ source: _source, ...item }) => item) };
}

export function publicQuotaSeries<
  T extends { source: string; account: string; bucket_id: string; slot: string },
>(rows: ReadonlyArray<T>, labels: ReadonlyMap<string, string>): Array<T> {
  return anonymizeUsageAccounts(rows, labels).map((row, index) => {
    const raw = rows[index]?.account;
    const scrub = (value: string) => (raw ? value.replaceAll(raw, () => row.account) : value);
    return { ...row, bucket_id: scrub(row.bucket_id), slot: scrub(row.slot) };
  });
}
