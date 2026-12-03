import {
  anonymizeUsageAccounts,
  buildDashboardAccountLabels,
  dashboardQuotaSubjects,
} from "@bilan/shared";
import type {
  BalanceHistoryResponse,
  OverviewResponse,
  QuotaResponse,
  UsageRangeResponse,
} from "@bilan/shared";
import { balanceSnapshots, quotaObservations, usageBuckets } from "@bilan/shared/db";
import type { BilanDb } from "@bilan/shared/db";
import { and, eq, gt, notInArray, or } from "drizzle-orm";

import { SUBSCRIPTION_PLUGINS, subscriptionPlugin } from "../plugins";

function legacyExclusions(plugin: (typeof SUBSCRIPTION_PLUGINS)[number]): ReadonlyArray<string> {
  return "legacyUnattributedAccounts" in plugin.usage
    ? (plugin.usage.legacyUnattributedAccounts ?? [])
    : [];
}

/** Sources with per-account usage attribution, excluding legacy placeholder accounts. */
export const accountUsageFilter = or(
  ...SUBSCRIPTION_PLUGINS.filter((plugin) => plugin.usage.hasPerAccountUsage).map((plugin) => {
    const excluded = legacyExclusions(plugin);
    return and(
      eq(usageBuckets.source, plugin.id),
      excluded.length === 0 ? undefined : notInArray(usageBuckets.account, [...excluded]),
    );
  }),
);

function isLegacyUnattributedAccount(row: { source: string; account: string }): number {
  return Number(
    subscriptionPlugin(row.source)?.usage.legacyUnattributedAccounts?.includes(row.account) ??
      false,
  );
}

export async function dashboardAccountLabels(database: BilanDb, source?: string) {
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
            accountUsageFilter,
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
  // Historical legacy placeholders follow already numbered accounts.
  accounts.sort(
    (a, b) =>
      a.source.localeCompare(b.source) ||
      isLegacyUnattributedAccount(a) - isLegacyUnattributedAccount(b) ||
      a.account.localeCompare(b.account),
  );
  return buildDashboardAccountLabels(accounts, subscriptionPlugin);
}

export function projectQuotaOverview(
  quota: QuotaResponse,
  now: Date,
  labels: ReadonlyMap<string, string>,
): QuotaResponse {
  return {
    ...quota,
    subjects: dashboardQuotaSubjects(quota.subjects, now, subscriptionPlugin, labels),
  };
}

export function projectOverview(
  overview: OverviewResponse,
  now: Date,
  labels: ReadonlyMap<string, string>,
): OverviewResponse {
  const balances = anonymizeUsageAccounts(
    overview.balances.map((balance) => ({ source: balance.provider, ...balance })),
    labels,
    subscriptionPlugin,
  );
  return {
    ...overview,
    balances: balances.map(({ source: _source, ...balance }) => balance),
    usage: {
      ...overview.usage,
      rows: anonymizeUsageAccounts(overview.usage.rows, labels, subscriptionPlugin),
    },
    quotas: projectQuotaOverview(overview.quotas, now, labels),
  };
}

export function projectUsageRange(
  range: UsageRangeResponse,
  labels: ReadonlyMap<string, string>,
): UsageRangeResponse {
  return {
    ...range,
    rows: anonymizeUsageAccounts(range.rows, labels, subscriptionPlugin),
    series: anonymizeUsageAccounts(range.series, labels, subscriptionPlugin),
  };
}

export function projectBalanceHistory(
  history: BalanceHistoryResponse,
  labels: ReadonlyMap<string, string>,
): BalanceHistoryResponse {
  const series = anonymizeUsageAccounts(
    history.series.map((item) => ({ source: history.provider, ...item })),
    labels,
    subscriptionPlugin,
  );
  return { ...history, series: series.map(({ source: _source, ...item }) => item) };
}

export function publicQuotaSeries<
  T extends { source: string; account: string; bucket_id: string; slot: string },
>(rows: ReadonlyArray<T>, labels: ReadonlyMap<string, string>): Array<T> {
  return anonymizeUsageAccounts(rows, labels, subscriptionPlugin).map((row, index) => {
    const raw = rows[index]?.account;
    const scrub = (value: string) => (raw ? value.replaceAll(raw, () => row.account) : value);
    return { ...row, bucket_id: scrub(row.bucket_id), slot: scrub(row.slot) };
  });
}
