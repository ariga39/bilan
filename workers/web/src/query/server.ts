/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-return, typescript/no-unsafe-member-access, typescript/no-unsafe-argument -- TanStack Start server-function boundary with framework-generated types */
import {
  anonymizeUsageAccounts,
  buildDashboardAccountLabels,
  dashboardQuotaSubjects,
  isUsageRangeWindow,
  isValidMonth,
  isValidTimeZone,
} from "@bilan/shared";
import type { BalanceProvider, OverviewResponse } from "@bilan/shared";
import type { D1Database } from "@cloudflare/workers-types";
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
import type { DashboardDataSource, UsageInput, UsageRangeInput } from "./dashboard";

async function dashboardAccountLabels(db: D1Database) {
  const { results } = await db
    .prepare(
      `SELECT source, account FROM quota_observations
     UNION SELECT source, account FROM usage_buckets WHERE source = 'agy' AND unit_count > 0`,
    )
    .all<{ source: string; account: string }>();
  results.sort((a, b) => a.source.localeCompare(b.source) || a.account.localeCompare(b.account));
  return buildDashboardAccountLabels(results);
}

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

export const dashboardServerSource: DashboardDataSource = {
  overview: (input) => getOverviewData({ data: input }),
  daily: (input) => getUsageDailyData({ data: input }),
  range: (input) => getUsageRangeData({ data: input }),
  history: (provider, days) => getHistoryData({ data: { provider, days } }),
};
