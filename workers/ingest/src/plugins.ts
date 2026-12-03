import { agyPlugin } from "@bilan/agy";
import { codexPlugin } from "@bilan/codex";
import { deepseekPlugin } from "@bilan/deepseek";
import { deepSeekPullAdapter } from "@bilan/deepseek/ingest";
import { opencodePlugin } from "@bilan/opencode";
import { openrouterPlugin } from "@bilan/openrouter";
import { openRouterPullAdapter } from "@bilan/openrouter/ingest";
import { createBalanceRegistry, createSubscriptionRegistry } from "@bilan/shared";
import type { PullAdapter } from "@bilan/shared/pull";

import type { Env } from "./types";

export const SUBSCRIPTION_PLUGINS = [codexPlugin, agyPlugin, opencodePlugin] as const;
export const subscriptionRegistry = createSubscriptionRegistry(SUBSCRIPTION_PLUGINS);

export const BALANCE_PLUGINS = [openrouterPlugin, deepseekPlugin] as const;
export const balanceRegistry = createBalanceRegistry(BALANCE_PLUGINS);

export type BalanceProvider = (typeof BALANCE_PLUGINS)[number]["id"];

export const PULL_ADAPTERS = {
  openrouter: openRouterPullAdapter,
  deepseek: deepSeekPullAdapter,
} satisfies Record<BalanceProvider, PullAdapter>;

export interface ConfiguredPullAdapter {
  readonly adapter: PullAdapter;
  readonly apiKey: string;
}

/**
 * Binds each provider's secret to its narrow pull adapter at the Worker
 * assembly boundary. Provider packages never see the ingest Env.
 */
export function configuredPullAdapters(env: Env): Array<ConfiguredPullAdapter> {
  const configured: Array<ConfiguredPullAdapter> = [];
  const openRouterKey = env.OPENROUTER_API_KEY ?? "";
  if (openRouterKey !== "") {
    configured.push({ adapter: PULL_ADAPTERS.openrouter, apiKey: openRouterKey });
  }
  const deepSeekKey = env.DEEPSEEK_API_KEY ?? "";
  if (deepSeekKey !== "") {
    configured.push({ adapter: PULL_ADAPTERS.deepseek, apiKey: deepSeekKey });
  }
  return configured;
}
