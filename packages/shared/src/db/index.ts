import type { D1Database } from "@cloudflare/workers-types";
import { drizzle } from "drizzle-orm/d1";

import {
  balanceSnapshots,
  modelRateAliases,
  modelRates,
  producers,
  quotaObservations,
  quotaWindows,
  usageBuckets,
} from "./schema";

export {
  balanceSnapshots,
  modelRateAliases,
  modelRates,
  producers,
  quotaObservations,
  quotaWindows,
  usageBuckets,
};

const schema = {
  balanceSnapshots,
  modelRateAliases,
  modelRates,
  producers,
  quotaObservations,
  quotaWindows,
  usageBuckets,
};

export function createDb(d1: D1Database) {
  return drizzle(d1, { schema });
}

export type BilanDb = ReturnType<typeof createDb>;
