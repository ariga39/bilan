import { syncGithub } from "./github-sync";
import type { BalanceSnapshotInput } from "@bilan/shared";
import { PullError } from "@bilan/shared/pull";

import { commitBalancePull, recordPullError } from "./db";
import { configuredPullAdapters } from "./plugins";
import type { ConfiguredPullAdapter } from "./plugins";
import { MODEL_RATES_CRON, syncModelRates } from "./model-rates";
import type { Env } from "./types";

function errorMessage(adapter: ConfiguredPullAdapter, error: unknown): string {
  if (error instanceof PullError) {
    return error.message;
  }
  return `${adapter.adapter.providerLabel} request failed`;
}

async function runAdapter(
  env: Env,
  configured: ConfiguredPullAdapter,
  sampledAt: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const { adapter, apiKey } = configured;
  let snapshots: Array<BalanceSnapshotInput>;

  try {
    snapshots = await adapter.pull(apiKey, sampledAt, fetchImpl);
  } catch (error) {
    await recordPullError(env, adapter, sampledAt, errorMessage(configured, error));
    return;
  }

  try {
    await commitBalancePull(env, adapter, sampledAt, snapshots);
  } catch {
    await recordPullError(env, adapter, sampledAt, `${adapter.providerLabel} storage write failed`);
  }
}

export async function runScheduledPulls(
  controller: ScheduledController,
  env: Env,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const sampledAt = new Date(controller.scheduledTime).toISOString();
  if (controller.cron === MODEL_RATES_CRON) {
    await syncModelRates(env, sampledAt, fetchImpl);
    return;
  }
  const enabled = configuredPullAdapters(env);

  await Promise.allSettled([
    ...enabled.map((adapter) => runAdapter(env, adapter, sampledAt, fetchImpl)),
    ...(controller.cron === "*/30 * * * *" ? [syncGithub(env, sampledAt)] : []),
  ]);
}
