import type { D1Database } from "@cloudflare/workers-types";
import { drizzle } from "drizzle-orm/d1";

import {
  balanceSnapshots,
  modelRateAliases,
  modelRates,
  producers,
  quotaObservations,
  quotaWindows,
  repoUsageBuckets,
  usageBuckets,
  usageIntervalTotals,
} from "./schema";

export {
  balanceSnapshots,
  modelRateAliases,
  modelRates,
  producers,
  quotaObservations,
  quotaWindows,
  repoUsageBuckets,
  usageBuckets,
  usageIntervalTotals,
};

const schema = {
  balanceSnapshots,
  modelRateAliases,
  modelRates,
  producers,
  quotaObservations,
  quotaWindows,
  repoUsageBuckets,
  usageBuckets,
  usageIntervalTotals,
};

export function createDb(d1: D1Database) {
  return drizzle(d1, { schema });
}

export type BilanDb = ReturnType<typeof createDb>;
export {
  githubConfiguredOwners,
  githubInstallations,
  githubExcludedRepos,
  githubRepositories,
  githubPullRequests,
  githubPendingRefreshes,
  githubWebhookDeliveries,
  syncCursors,
} from "./schema";
