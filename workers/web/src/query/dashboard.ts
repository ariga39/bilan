import type {
  BalanceHistoryResponse,
  BalanceProvider,
  OverviewResponse,
  QuotaHistoryResponse,
  QuotaHistoryInput,
  QuotaResetsInput,
  QuotaResetsResponse,
  WeeklyQuotaInput,
  WeeklyQuotaResponse,
  UsageRangeResponse,
  UsageRangeWindow,
} from "@bilan/shared";
import { queryOptions } from "@tanstack/react-query";

import type { DashboardSearch } from "../search";

export interface UsageInput {
  timezone: string;
  month: string;
}

export interface UsageRangeInput {
  timezone: string;
  window: UsageRangeWindow;
}

export interface DashboardDataSource {
  overview(input: UsageInput): Promise<OverviewResponse>;
  range(input: UsageRangeInput): Promise<UsageRangeResponse>;
  quotaResets(input: QuotaResetsInput): Promise<QuotaResetsResponse>;
  quotaHistory(input: QuotaHistoryInput): Promise<QuotaHistoryResponse>;
  weeklyQuota(input: WeeklyQuotaInput): Promise<WeeklyQuotaResponse>;
  history(provider: BalanceProvider, days: number): Promise<BalanceHistoryResponse>;
}

export const overviewQueryOptions = (dataSource: DashboardDataSource, search: DashboardSearch) =>
  queryOptions({
    queryKey: ["overview", search.tz, search.month],
    queryFn: () => dataSource.overview({ timezone: search.tz, month: search.month }),
    staleTime: 60_000,
  });

export const usageRangeQueryOptions = (
  dataSource: DashboardDataSource,
  search: DashboardSearch,
) => {
  const window = search.range ?? "24h";
  return queryOptions({
    queryKey: ["usage-range", search.tz, window],
    queryFn: () => dataSource.range({ timezone: search.tz, window }),
    staleTime: 60_000,
  });
};

export const historyQueryOptions = (
  dataSource: DashboardDataSource,
  provider: BalanceProvider,
  days = 30,
) =>
  queryOptions({
    queryKey: ["balance-history", provider, days],
    queryFn: () => dataSource.history(provider, days),
    staleTime: 60_000,
  });

export const quotaHistoryQueryOptions = (
  dataSource: DashboardDataSource,
  input: QuotaHistoryInput,
) =>
  queryOptions({
    queryKey: ["quota-history", input.source, input.range, input.window],
    queryFn: () => dataSource.quotaHistory(input),
    staleTime: 60_000,
  });

export const weeklyQuotaQueryOptions = (dataSource: DashboardDataSource, input: WeeklyQuotaInput) =>
  queryOptions({
    queryKey: ["quota-weekly-value", input.source, input.weeks],
    queryFn: () => dataSource.weeklyQuota(input),
    staleTime: 60_000,
  });

const QUOTA_STALE_TIME = 5 * 60_000;

export const quotaResetsQueryOptions = (dataSource: DashboardDataSource, input: QuotaResetsInput) =>
  queryOptions({
    queryKey: ["quota-resets", input],
    queryFn: () => dataSource.quotaResets(input),
    staleTime: QUOTA_STALE_TIME,
  });
