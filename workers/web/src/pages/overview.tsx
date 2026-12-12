import type { BalanceHistoryResponse, OverviewResponse } from "@bilan/shared";
import {
  BalanceCard,
  BalanceHistoryChart,
  Card,
  CardContent,
  HealthSummary,
  SectionLabel,
  UsageEntry,
} from "@bilan/ui";
import { Activity, AlertTriangle, CircleDollarSign, History } from "lucide-react";

import {
  balanceClientDescriptor,
  balancePresentation,
  overviewQuotaDescriptors,
  usagePresentation,
} from "../client-plugins";
import { isBalanceProvider } from "../plugins";
import type { BalanceProvider } from "../plugins";
import type { TimezoneSearch } from "../search";
import { usageHref } from "../search";
import { visibleUsageAccounts } from "./usage-accounts";

export function QuotaCards({ quota }: { quota: OverviewResponse["quotas"] }) {
  const heroes = overviewQuotaDescriptors("quota-hero");
  const wides = overviewQuotaDescriptors("quota-wide");
  const renderCard = (descriptor: ReturnType<typeof overviewQuotaDescriptors>[number]) => {
    const { Component } = descriptor.overviewQuota;
    return (
      <Component
        key={descriptor.plugin.id}
        subjects={quota.subjects.filter((subject) => subject.source === descriptor.plugin.id)}
      />
    );
  };

  return (
    <div className="space-y-3.5">
      <div className="mt-14 grid gap-x-4 gap-y-16 sm:mt-16 lg:grid-cols-2 lg:gap-y-4">
        {heroes.map(renderCard)}
      </div>
      {wides.map(renderCard)}
    </div>
  );
}

function HistorySection({
  providers,
  histories,
  loading,
  error,
}: {
  providers: Array<BalanceProvider>;
  histories: Partial<Record<BalanceProvider, BalanceHistoryResponse>>;
  loading: boolean;
  error: string | null;
}) {
  if (providers.length === 0) {
    return null;
  }
  const series = providers.flatMap((provider) =>
    (histories[provider]?.series ?? []).map((item) => ({ provider, series: item })),
  );
  return (
    <section className="min-w-0">
      <SectionLabel icon={History} title="Balance history (30d)" />
      {error && series.length > 0 ? (
        <p
          role="alert"
          className="mb-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
        >
          {error} Showing cached history.
        </p>
      ) : null}
      {series.length > 0 ? (
        <div className="grid gap-3 lg:grid-cols-2">
          {series.map(({ provider, series: item }) => {
            const descriptor = balanceClientDescriptor(provider);
            return (
              <BalanceHistoryChart
                key={`${provider}-${item.account}-${item.currency}`}
                label={descriptor?.plugin.label ?? provider}
                lineColor={descriptor?.accent.line ?? "var(--chart-1)"}
                series={item}
              />
            );
          })}
        </div>
      ) : loading ? (
        <p className="rounded-lg border border-dashed px-3 py-3 text-xs text-muted-foreground">
          Loading 30-day balance history…
        </p>
      ) : (
        <p className="rounded-lg border border-dashed px-3 py-3 text-xs text-muted-foreground">
          {error ?? "No balance history yet."}
        </p>
      )}
    </section>
  );
}

export function OverviewDashboard({
  search,
  overview,
  histories,
  historyLoading = false,
  historyError = null,
  refreshError = null,
  onOpenUsage,
}: {
  search: TimezoneSearch;
  overview: OverviewResponse;
  histories: Partial<Record<BalanceProvider, BalanceHistoryResponse>>;
  historyLoading?: boolean;
  historyError?: string | null;
  refreshError?: string | null;
  onOpenUsage: () => void;
}) {
  const today = overview.activity_today;
  const historyProviders: Array<BalanceProvider> = [
    ...new Set(overview.balances.map((balance) => balance.provider)),
  ].filter(isBalanceProvider);
  const usageOverview = {
    ...overview,
    usage: {
      ...overview.usage,
      rows: visibleUsageAccounts(overview.usage.rows),
    },
  };

  return (
    <>
      {refreshError ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
        >
          {refreshError}
        </div>
      ) : null}

      <section className="min-w-0">
        <QuotaCards quota={overview.quotas} />
      </section>

      {today && (
        <a
          href={"/activity/today" + (search.tz ? "?tz=" + encodeURIComponent(search.tz) : "")}
          className="block rounded-xl hover:ring-1 hover:ring-starlight-gold/50"
        >
          <Card className="flex flex-wrap items-center justify-between gap-4 p-4 sm:flex-row">
            <div>
              <h3 className="font-semibold text-starlight-parchment">Today&apos;s Activity</h3>
              {!today.coverage_complete && (
                <span className="rounded bg-amber-300/10 px-2 py-1 text-xs text-amber-200">
                  Sync incomplete
                </span>
              )}
            </div>
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              {(
                [
                  ["Merged PRs", today.merged_today],
                  ["Opened PRs", today.opened_today],
                  ["Needs Attention", today.attention_count],
                  ["Active Repos", today.active_repos_today],
                ] as const
              ).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="font-semibold text-starlight-star tabular-nums">
                    {!today.coverage_complete && !value ? "—" : value}
                  </dd>
                </div>
              ))}
            </dl>
          </Card>
        </a>
      )}
      <UsageEntry
        overview={usageOverview}
        href={usageHref(search)}
        onOpenUsage={onOpenUsage}
        presentations={usagePresentation}
      />

      {overview.balances.length > 0 ? (
        <section className="min-w-0">
          <SectionLabel icon={CircleDollarSign} title="Balances" />
          <div className="grid gap-3 lg:grid-cols-2">
            {overview.balances.map((balance) => {
              const presentation = balancePresentation(balance.provider);
              return (
                <BalanceCard
                  key={`${balance.provider}-${balance.account}-${balance.currency}`}
                  balance={balance}
                  label={presentation?.label ?? balance.provider}
                  accent={presentation?.accent}
                  reportsCumulativeUsage={presentation?.reportsCumulativeUsage ?? false}
                />
              );
            })}
          </div>
        </section>
      ) : (
        <div className="flex items-center justify-between rounded-xl border border-dashed border-starlight-gold/25 bg-starlight-dusk/60 px-3.5 py-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <CircleDollarSign className="size-3.5 text-starlight-gold/70" aria-hidden="true" />
            Balances
          </span>
          <span>Not configured</span>
        </div>
      )}

      <HistorySection
        providers={historyProviders}
        histories={histories}
        loading={historyLoading}
        error={historyError}
      />

      <section className="min-w-0">
        <SectionLabel icon={Activity} title="Collectors" />
        <HealthSummary overview={overview} />
      </section>

      {overview.producers.length === 0 && overview.balances.length === 0 ? (
        <Card className="border-dashed py-4">
          <CardContent className="flex items-center gap-2 px-4 text-sm text-muted-foreground">
            <AlertTriangle className="size-4" />
            No collector data has arrived yet.
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
