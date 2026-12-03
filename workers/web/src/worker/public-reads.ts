import type { BalanceProvider } from "@bilan/shared";
import { createDb } from "@bilan/shared/db";
import type { D1Database } from "@cloudflare/workers-types";

import {
  dashboardAccountLabels,
  projectBalanceHistory,
  projectOverview,
  projectUsageRange,
} from "./dashboard-accounts";
import { getBalanceHistory, getOverview, getUsageRange } from "./queries";

export async function readOverview(
  db: D1Database,
  input: NonNullable<Parameters<typeof getOverview>[2]>,
) {
  const now = new Date();
  const [overview, labels] = await Promise.all([
    getOverview(db, now, input),
    dashboardAccountLabels(createDb(db)),
  ]);
  return projectOverview(overview, now, labels);
}

export async function readUsageRange(db: D1Database, input: Parameters<typeof getUsageRange>[1]) {
  const [range, labels] = await Promise.all([
    getUsageRange(db, input),
    dashboardAccountLabels(createDb(db)),
  ]);
  return projectUsageRange(range, labels);
}

export async function readBalanceHistory(db: D1Database, provider: BalanceProvider, days: number) {
  const [history, labels] = await Promise.all([
    getBalanceHistory(db, provider, days),
    dashboardAccountLabels(createDb(db)),
  ]);
  return projectBalanceHistory(history, labels);
}
