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
    const overview = await getOverview(env.DB, now, data);
    const accountLabels = buildDashboardAccountLabels(overview.quotas.subjects);
    return {
      ...overview,
      usage: {
        ...overview.usage,
        rows: anonymizeUsageAccounts(overview.usage.rows, accountLabels),
      },
      quotas: {
        ...overview.quotas,
        subjects: dashboardQuotaSubjects(overview.quotas.subjects, now),
      },
    };
  });

const getUsageDailyData = createServerFn({ method: "GET" })
  .validator(validateUsageInput)
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    const daily = await getUsageDaily(env.DB, data);
    return {
      ...daily,
      rows: anonymizeUsageAccounts(daily.rows),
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
    const range = await getUsageRange(env.DB, data);
    const known = buildDashboardAccountLabels([
      ...range.series.flatMap((item) =>
        item.account ? [{ source: item.source, account: item.account }] : [],
      ),
      ...range.rows.flatMap((row) =>
        row.account ? [{ source: row.source, account: row.account }] : [],
      ),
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
