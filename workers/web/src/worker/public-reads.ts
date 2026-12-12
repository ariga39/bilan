import { readActivityToday } from "./activity";
import { createDb } from "@bilan/shared/db";
import type { D1Database } from "@cloudflare/workers-types";

import type { BalanceProvider } from "../plugins";
import { getBalanceHistory, getBalanceViews, loadLatestBalances } from "./balances";
import {
  dashboardAccountLabels,
  projectBalanceHistory,
  projectOverview,
  projectUsageRange,
} from "./dashboard-accounts";
import { loadProducers, producerIntervals, toProducerHealth } from "./producers";
import { getQuotaOverview } from "./quota/index";
import { getMonthlyUsage, getUsageRange } from "./usage";

export async function readOverview(db: D1Database, input: { timezone: string; month: string }) {
  const database = createDb(db);
  const now = new Date();
  const [producerRows, latestBalances, usage, quotas, labels, activity_today] = await Promise.all([
    loadProducers(database),
    loadLatestBalances(database),
    getMonthlyUsage(database, input.timezone, input.month, now),
    getQuotaOverview(database, now),
    dashboardAccountLabels(database),
    readActivityToday(db, input.timezone),
  ]);
  const balances = await getBalanceViews(
    database,
    latestBalances,
    producerIntervals(producerRows),
    now,
  );
  return projectOverview(
    {
      activity_today,
      generated_at: now.toISOString(),
      producers: producerRows.map((row) => toProducerHealth(row, now.getTime())),
      balances,
      usage,
      quotas,
    },
    now,
    labels,
  );
}

export async function readUsageRange(db: D1Database, input: Parameters<typeof getUsageRange>[1]) {
  const database = createDb(db);
  const [range, labels] = await Promise.all([
    getUsageRange(database, input),
    dashboardAccountLabels(database),
  ]);
  return projectUsageRange(range, labels);
}

export async function readBalanceHistory(db: D1Database, provider: BalanceProvider, days: number) {
  const database = createDb(db);
  const [history, labels] = await Promise.all([
    getBalanceHistory(database, provider, days),
    dashboardAccountLabels(database),
  ]);
  return projectBalanceHistory(history, labels);
}
