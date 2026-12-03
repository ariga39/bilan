/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-return, typescript/no-unsafe-member-access, typescript/no-unsafe-argument -- TanStack Start server-function boundary with framework-generated types */
import {
  anonymizeUsageAccounts,
  dashboardQuotaSubjects,
  isQuotaRange,
  isQuotaWeekCount,
  isUsageRangeWindow,
  isValidMonth,
  isValidTimeZone,
} from "@bilan/shared";
import type { BalanceProvider, OverviewResponse, QuotaRange } from "@bilan/shared";
import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { env } from "cloudflare:workers";

import {
  getBalanceHistory,
  getOverview,
  getUsageDaily,
  getUsageRange,
  isBalanceProvider,
} from "~/worker/queries";
import { dashboardAccountLabels } from "~/worker/dashboard-accounts";
import { getQuotaHistory } from "~/worker/quota-history";
import { getWeeklyQuotaValue } from "~/worker/quota-weekly-value";
import type { DashboardDataSource, UsageInput, UsageRangeInput } from "./dashboard";

function validateUsageInput(input: UsageInput): UsageInput {
  if (!isValidTimeZone(input.timezone) || !isValidMonth(input.month)) {
    throw new Error("invalid_usage_query");
  }
  return input;
}

const getOverviewData = createServerFn({ method: "GET" })
  .validator(validateUsageInput)
  .handler(async ({ data }): Promise<OverviewResponse> => {
    setResponseHeader("Cache-Control", "private, no-store");
    const now = new Date();
    const [overview, accountLabels] = await Promise.all([
      getOverview(env.DB, now, data),
      dashboardAccountLabels(env.DB),
    ]);
    return {
      ...overview,
      usage: {
        ...overview.usage,
        rows: anonymizeUsageAccounts(overview.usage.rows, accountLabels),
      },
      quotas: {
        ...overview.quotas,
        subjects: dashboardQuotaSubjects(overview.quotas.subjects, now, accountLabels),
      },
    };
  });

const getUsageDailyData = createServerFn({ method: "GET" })
  .validator(validateUsageInput)
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    const [daily, accountLabels] = await Promise.all([
      getUsageDaily(env.DB, data),
      dashboardAccountLabels(env.DB),
    ]);
    return {
      ...daily,
      rows: anonymizeUsageAccounts(daily.rows, accountLabels),
    };
  });

function validateRangeInput(input: UsageRangeInput): UsageRangeInput {
  if (!isValidTimeZone(input.timezone) || !isUsageRangeWindow(input.window)) {
    throw new Error("invalid_usage_query");
  }
  return input;
}

const getUsageRangeData = createServerFn({ method: "GET" })
  .validator(validateRangeInput)
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    const [range, known] = await Promise.all([
      getUsageRange(env.DB, data),
      dashboardAccountLabels(env.DB),
    ]);
    return {
      ...range,
      series: anonymizeUsageAccounts(range.series, known),
      rows: anonymizeUsageAccounts(range.rows, known),
    };
  });

const getHistoryData = createServerFn({ method: "GET" })
  .validator((input: { provider: BalanceProvider; days: number }) => {
    if (
      !isBalanceProvider(input.provider) ||
      !Number.isInteger(input.days) ||
      input.days < 1 ||
      input.days > 365
    ) {
      throw new Error("invalid_history_query");
    }
    return input;
  })
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    return getBalanceHistory(env.DB, data.provider, data.days);
  });

const getQuotaHistoryData = createServerFn({ method: "GET" })
  .validator((range: QuotaRange) => {
    if (!isQuotaRange(range)) {
      throw new Error("invalid_quota_query");
    }
    return range;
  })
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    return getQuotaHistory(env.DB, data);
  });

const getWeeklyQuotaData = createServerFn({ method: "GET" })
  .validator((weeks: number) => {
    if (!isQuotaWeekCount(weeks)) {
      throw new Error("invalid_quota_query");
    }
    return weeks;
  })
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    return getWeeklyQuotaValue(env.DB, data);
  });

export const dashboardServerSource: DashboardDataSource = {
  quotaHistory: (range) => getQuotaHistoryData({ data: range }),
  weeklyQuota: (weeks) => getWeeklyQuotaData({ data: weeks }),
  overview: (input) => getOverviewData({ data: input }),
  daily: (input) => getUsageDailyData({ data: input }),
  range: (input) => getUsageRangeData({ data: input }),
  history: (provider, days) => getHistoryData({ data: { provider, days } }),
};
