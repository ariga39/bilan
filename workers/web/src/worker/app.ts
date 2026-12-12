import {
  DEFAULT_TIMEZONE,
  isPRStateFilter,
  currentMonthInTimeZone,
  isQuotaRange,
  isQuotaHistoryWindow,
  isQuotaResetLimit,
  isQuotaWeekCount,
  isUsageRangeWindow,
  isValidMonth,
  isValidTimeZone,
} from "@bilan/shared";
import { createDb } from "@bilan/shared/db";
import { readActivity } from "./activity";
import { Hono } from "hono";

import { isBalanceProvider, isQuotaSource, isWeeklyQuotaSource } from "../plugins";

import { readBalanceHistory, readOverview, readUsageRange } from "./public-reads";
import { getQuotaResets } from "./quota/resets";
import { getQuotaHistory } from "./quota/history";
import { getWeeklyQuotaValue } from "./quota/weekly-value";
import { quotaRoutes } from "./quota/index";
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

app.get("/api/v1/activity/summary", async (c) => {
  const { tz: timezone = DEFAULT_TIMEZONE, window = "today", repo, state } = c.req.query();
  if (
    !isValidTimeZone(timezone) ||
    !["today", "7d", "30d"].includes(window) ||
    (state !== undefined && !isPRStateFilter(state))
  ) {
    return c.json({ error: "invalid_activity_query" }, 400);
  }
  c.header("cache-control", "no-store");
  return c.json(await readActivity(c.env.DB, { timezone, window, repo, state }));
});
app.get("/api/v1/overview", async (context) => {
  const usageQuery = parseUsageQuery(context);
  if (usageQuery === null) {
    return context.json({ error: "invalid_usage_query" }, 400);
  }
  context.header("cache-control", "no-store");
  return context.json(await readOverview(context.env.DB, usageQuery));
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
  context.header("cache-control", "no-store");
  return context.json(await readUsageRange(context.env.DB, { timezone, window }));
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

  const history = await readBalanceHistory(context.env.DB, provider, days);
  context.header("cache-control", "no-store");
  return context.json(history);
});

app.get("/api/v1/quotas/history", async (context) => {
  const range = context.req.query("range") ?? "30d";
  const source = context.req.query("source");
  const window = context.req.query("window") ?? "7d";
  if (!isQuotaRange(range) || !isQuotaSource(source) || !isQuotaHistoryWindow(window)) {
    return context.json({ error: "invalid_quota_query" }, 400);
  }
  context.header("cache-control", "no-store");
  return context.json(await getQuotaHistory(createDb(context.env.DB), { source, range, window }));
});

app.get("/api/v1/quotas/weekly-value", async (context) => {
  const input = context.req.query("weeks") ?? "12";
  const source = context.req.query("source");
  const weeks = Number(input);
  if (!/^\d+$/u.test(input) || !isQuotaWeekCount(weeks) || !isWeeklyQuotaSource(source)) {
    return context.json({ error: "invalid_quota_query" }, 400);
  }
  context.header("cache-control", "no-store");
  return context.json(await getWeeklyQuotaValue(createDb(context.env.DB), { source, weeks }));
});

app.get("/api/v1/quotas/resets", async (context) => {
  const range = context.req.query("range") ?? "7d";
  const source = context.req.query("source");
  const window = context.req.query("window");
  const midCycleOnly = context.req.query("midCycleOnly");
  const limit = context.req.query("limit");
  if (
    !isQuotaRange(range) ||
    (source !== undefined && !isQuotaSource(source)) ||
    (window !== undefined && !isQuotaHistoryWindow(window)) ||
    (midCycleOnly !== undefined && midCycleOnly !== "true" && midCycleOnly !== "false") ||
    (limit !== undefined && (!/^\d+$/u.test(limit) || !isQuotaResetLimit(Number(limit))))
  ) {
    return context.json({ error: "invalid_quota_query" }, 400);
  }
  context.header("cache-control", "no-store");
  return context.json(
    await getQuotaResets(createDb(context.env.DB), {
      range,
      source,
      window,
      midCycleOnly: midCycleOnly === "true",
      limit: limit === undefined ? undefined : Number(limit),
    }),
  );
});
app.route("/", quotaRoutes);

app.get("/api/*", (context) => context.json({ error: "not_found" }, 404));

app.notFound((context) => context.json({ error: "not_found" }, 404));
