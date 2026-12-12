import { DEFAULT_QUOTA_RESET_LIMIT } from "@bilan/shared";
import type {
  BalanceHistoryResponse,
  OverviewResponse,
  PRStateFilter,
  QuotaHistoryResponse,
  QuotaHistoryInput,
  QuotaRange,
  QuotaResetsInput,
  QuotaResetsResponse,
  WeeklyQuotaInput,
  WeeklyQuotaResponse,
  UsageRangeResponse,
  UsageRangeWindow,
} from "@bilan/shared";
import { queryOptions } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { isWeeklyQuotaSource } from "../plugins";
import type { BalanceProvider, QuotaSource } from "../plugins";
import type { ActivitySummary } from "../worker/activity";

export interface UsageInput {
  timezone: string;
  month: string;
}

export interface UsageRangeInput {
  timezone: string;
  window: UsageRangeWindow;
}

export interface ActivityInput {
  timezone: string;
  window: string;
  repo?: string | undefined;
  state?: PRStateFilter | undefined;
}
export const activityQueryOptions = (source: DashboardDataSource, input: ActivityInput) =>
  queryOptions({
    queryKey: ["activity", input],
    queryFn: () => source.activity(input),
    staleTime: 60_000,
  });
export interface DashboardDataSource {
  activity(input: ActivityInput): Promise<ActivitySummary>;
  overview(input: UsageInput): Promise<OverviewResponse>;
  range(input: UsageRangeInput): Promise<UsageRangeResponse>;
  quotaHistory(input: QuotaHistoryInput): Promise<QuotaHistoryResponse>;
  weeklyQuota(input: WeeklyQuotaInput): Promise<WeeklyQuotaResponse>;
  quotaResets(input: QuotaResetsInput): Promise<QuotaResetsResponse>;
  history(provider: BalanceProvider, days: number): Promise<BalanceHistoryResponse>;
}

export const overviewQueryOptions = (dataSource: DashboardDataSource, input: UsageInput) =>
  queryOptions({
    queryKey: ["overview", input.timezone, input.month],
    queryFn: () => dataSource.overview(input),
    staleTime: 60_000,
  });

export const usageRangeQueryOptions = (dataSource: DashboardDataSource, input: UsageRangeInput) =>
  queryOptions({
    queryKey: ["usage-range", input.timezone, input.window],
    queryFn: () => dataSource.range(input),
    staleTime: 60_000,
  });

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

const QUOTA_STALE_TIME = 5 * 60_000;
export const DEFAULT_QUOTA_RANGE: QuotaRange = "30d";
export const QUOTA_RESET_SCOPE = { range: "7d", limit: DEFAULT_QUOTA_RESET_LIMIT } as const;

export const quotaHistoryQueryOptions = (
  dataSource: DashboardDataSource,
  input: QuotaHistoryInput,
) =>
  queryOptions({
    queryKey: ["quota-history", input.source, input.range, input.window],
    queryFn: () => dataSource.quotaHistory(input),
    staleTime: QUOTA_STALE_TIME,
  });

export const weeklyQuotaQueryOptions = (dataSource: DashboardDataSource, input: WeeklyQuotaInput) =>
  queryOptions({
    queryKey: ["quota-weekly-value", input.source, input.weeks],
    queryFn: () => dataSource.weeklyQuota(input),
    staleTime: QUOTA_STALE_TIME,
  });

export const quotaResetsQueryOptions = (dataSource: DashboardDataSource, input: QuotaResetsInput) =>
  queryOptions({
    queryKey: ["quota-resets", input],
    queryFn: () => dataSource.quotaResets(input),
    staleTime: QUOTA_STALE_TIME,
  });

export async function loadQuotaPlatform(
  { queryClient, dataSource }: { queryClient: QueryClient; dataSource: DashboardDataSource },
  source: QuotaSource,
  range: QuotaRange,
) {
  // Await the scoped first paint during SSR. In the browser the mounted view's
  // query retains its previous range while the next range loads.
  if (typeof document !== "undefined") {
    return;
  }
  await Promise.all([
    queryClient.ensureQueryData(
      quotaHistoryQueryOptions(dataSource, { source, range, window: "7d" }),
    ),
    isWeeklyQuotaSource(source)
      ? queryClient.ensureQueryData(weeklyQuotaQueryOptions(dataSource, { source, weeks: 12 }))
      : undefined,
  ]);
}
