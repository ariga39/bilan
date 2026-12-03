import {
  DEFAULT_TIMEZONE,
  currentMonthInTimeZone,
  isQuotaRange,
  isQuotaSource,
  isQuotaWeekCount,
  isUsageRangeWindow,
  isValidMonth,
  isValidTimeZone,
} from "@bilan/shared";
import { Hono } from "hono";

import {
  getBalanceHistory,
  getOverview,
  getUsageDaily,
  getUsageRange,
  isBalanceProvider,
} from "./queries";
import {
  dashboardAccountLabels,
  publicCodexQuotaHashes,
  publicCodexUsageAccounts,
} from "./dashboard-accounts";
import { getQuotaHistory } from "./quota-history";
import { getWeeklyQuotaValue } from "./quota-weekly-value";
import { quotaRoutes } from "./quota";
import type { Env } from "./types";

export const app = new Hono<{ Bindings: Env }>();

interface UsageQuery {
  timezone: string;
  month: string;
}

function parseUsageQuery(context: {
  req: { query: (name: string) => string | undefined };
}): UsageQuery | null {
  const timezone = context.req.query("tz") ?? DEFAULT_TIMEZONE;
  if (!isValidTimeZone(timezone)) {
    return null;
  }
  const month = context.req.query("month") ?? currentMonthInTimeZone(new Date(), timezone);
  if (!isValidMonth(month)) {
    return null;
  }
  return { timezone, month };
}

app.get("/api/v1/overview", async (context) => {
  const usageQuery = parseUsageQuery(context);
  if (usageQuery === null) {
    return context.json({ error: "invalid_usage_query" }, 400);
  }
  const now = new Date();
  const db = context.env.DB;
  const [overview, labels] = await Promise.all([
    getOverview(db, now, usageQuery),
    dashboardAccountLabels(db),
  ]);
  context.header("cache-control", "no-store");
  return context.json({
    ...overview,
    usage: { ...overview.usage, rows: publicCodexUsageAccounts(overview.usage.rows, labels) },
    quotas: {
      ...overview.quotas,
      subjects: publicCodexQuotaHashes(overview.quotas.subjects, now, labels),
    },
  });
});

app.get("/api/v1/usage/daily", async (context) => {
  const usageQuery = parseUsageQuery(context);
  if (usageQuery === null) {
    return context.json({ error: "invalid_usage_query" }, 400);
  }
  const db = context.env.DB;
  const [daily, labels] = await Promise.all([
    getUsageDaily(db, usageQuery),
    dashboardAccountLabels(db),
  ]);
  context.header("cache-control", "no-store");
  return context.json({ ...daily, rows: publicCodexUsageAccounts(daily.rows, labels) });
});

app.get("/api/v1/usage/range", async (context) => {
  const timezone = context.req.query("tz") ?? DEFAULT_TIMEZONE;
  if (!isValidTimeZone(timezone)) {
    return context.json({ error: "invalid_usage_query" }, 400);
  }
  const window = context.req.query("window") ?? "24h";
  if (!isUsageRangeWindow(window)) {
    return context.json({ error: "invalid_usage_query" }, 400);
  }
  const db = context.env.DB;
  const [range, labels] = await Promise.all([
    getUsageRange(db, { timezone, window }),
    dashboardAccountLabels(db),
  ]);
  context.header("cache-control", "no-store");
  return context.json({
    ...range,
    rows: publicCodexUsageAccounts(range.rows, labels),
    series: publicCodexUsageAccounts(range.series, labels),
  });
});

app.get("/api/v1/balances/history", async (context) => {
  const provider = context.req.query("provider");
  if (!isBalanceProvider(provider)) {
    return context.json({ error: "invalid_provider" }, 400);
  }

  const daysRaw = context.req.query("days") ?? "30";
  if (!/^\d+$/u.test(daysRaw)) {
    return context.json({ error: "invalid_days" }, 400);
  }

  const days = Number(daysRaw);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    return context.json({ error: "invalid_days" }, 400);
  }

  const history = await getBalanceHistory(context.env.DB, provider, days);
  context.header("cache-control", "no-store");
  return context.json(history);
});

app.get("/api/v1/quotas/history", async (context) => {
  const range = context.req.query("range") ?? "30d";
  const source = context.req.query("source");
  if (!isQuotaRange(range) || (source !== undefined && !isQuotaSource(source))) {
    return context.json({ error: "invalid_quota_query" }, 400);
  }
  context.header("cache-control", "no-store");
  return context.json(await getQuotaHistory(context.env.DB, range, source));
});

app.get("/api/v1/quotas/weekly-value", async (context) => {
  const input = context.req.query("weeks") ?? "12";
  const weeks = Number(input);
  if (!/^\d+$/u.test(input) || !isQuotaWeekCount(weeks)) {
    return context.json({ error: "invalid_quota_query" }, 400);
  }
  context.header("cache-control", "no-store");
  return context.json(await getWeeklyQuotaValue(context.env.DB, weeks));
});

app.route("/", quotaRoutes);

app.get("/api/*", (context) => context.json({ error: "not_found" }, 404));

app.notFound((context) => context.json({ error: "not_found" }, 404));
