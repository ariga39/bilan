/* oxlint-disable typescript/no-unsafe-call, typescript/no-unsafe-return -- TanStack Start server-function boundary with framework-generated types */
import {
  isQuotaHistoryWindow,
  isPRStateFilter,
  isQuotaRange,
  isQuotaResetLimit,
  isQuotaWeekCount,
  isUsageRangeWindow,
  isValidMonth,
  isValidTimeZone,
} from "@bilan/shared";
import type { QuotaHistoryInput, QuotaResetsInput, WeeklyQuotaInput } from "@bilan/shared";
import { createDb } from "@bilan/shared/db";
import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { env } from "cloudflare:workers";
import { isBalanceProvider, isQuotaSource, isWeeklyQuotaSource } from "../plugins";
import type { BalanceProvider } from "../plugins";
import { readBalanceHistory, readOverview, readUsageRange } from "@/worker/public-reads";
import { getQuotaResets } from "@/worker/quota/resets";
import { getQuotaHistory } from "@/worker/quota/history";
import { getWeeklyQuotaValue } from "@/worker/quota/weekly-value";
import type { DashboardDataSource, UsageInput, UsageRangeInput } from "./dashboard";
import { readActivity } from "../worker/activity";
import type { ActivityInput } from "./dashboard";

const getOverviewData = createServerFn({ method: "GET" })
  .validator((input: UsageInput) => {
    if (!isValidTimeZone(input.timezone) || !isValidMonth(input.month)) {
      throw new Error("invalid_usage_query");
    }
    return input;
  })
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    return readOverview(env.DB, data);
  });

const getUsageRangeData = createServerFn({ method: "GET" })
  .validator((input: UsageRangeInput) => {
    if (!isValidTimeZone(input.timezone) || !isUsageRangeWindow(input.window)) {
      throw new Error("invalid_usage_query");
    }
    return input;
  })
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    return readUsageRange(env.DB, data);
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
    return readBalanceHistory(env.DB, data.provider, data.days);
  });

const getQuotaHistoryData = createServerFn({ method: "GET" })
  .validator((input: QuotaHistoryInput) => {
    if (
      !isQuotaSource(input.source) ||
      !isQuotaRange(input.range) ||
      !isQuotaHistoryWindow(input.window)
    ) {
      throw new Error("invalid_quota_query");
    }
    return input;
  })
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    return getQuotaHistory(createDb(env.DB), data);
  });

const getWeeklyQuotaData = createServerFn({ method: "GET" })
  .validator((input: WeeklyQuotaInput) => {
    if (!isWeeklyQuotaSource(input.source) || !isQuotaWeekCount(input.weeks)) {
      throw new Error("invalid_quota_query");
    }
    return input;
  })
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    return getWeeklyQuotaValue(createDb(env.DB), data);
  });

const getQuotaResetsData = createServerFn({ method: "GET" })
  .validator((input: QuotaResetsInput) => {
    if (
      !isQuotaRange(input.range) ||
      (input.source !== undefined && !isQuotaSource(input.source)) ||
      (input.window !== undefined && !isQuotaHistoryWindow(input.window)) ||
      (input.midCycleOnly !== undefined && typeof input.midCycleOnly !== "boolean") ||
      (input.limit !== undefined && !isQuotaResetLimit(input.limit))
    ) {
      throw new Error("invalid_quota_query");
    }
    return input;
  })
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    return getQuotaResets(createDb(env.DB), data);
  });

const getActivity = createServerFn({ method: "GET" })
  .validator((input: ActivityInput) => {
    if (
      !isValidTimeZone(input.timezone) ||
      !["today", "7d", "30d"].includes(input.window) ||
      (input.state !== undefined && !isPRStateFilter(input.state)) ||
      (input.repo !== undefined && typeof input.repo !== "string")
    ) {
      throw Error("invalid_activity_query");
    }
    return input;
  })
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    return readActivity(env.DB, data);
  });
export const dashboardServerSource: DashboardDataSource = {
  activity: (input) => getActivity({ data: input }),
  quotaResets: (input) => getQuotaResetsData({ data: input }),
  quotaHistory: (input) => getQuotaHistoryData({ data: input }),
  weeklyQuota: (input) => getWeeklyQuotaData({ data: input }),
  overview: (input) => getOverviewData({ data: input }),
  range: (input) => getUsageRangeData({ data: input }),
  history: (provider, days) => getHistoryData({ data: { provider, days } }),
};
