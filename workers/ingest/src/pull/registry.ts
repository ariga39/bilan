import { BALANCE_PLUGINS } from "@bilan/shared";
import type { BalanceProvider, BalanceSnapshotInput } from "@bilan/shared";

import type { Env } from "../types";
import { deepSeekAdapter } from "./deepseek";
import { openRouterAdapter } from "./openrouter";

export interface PullAdapter {
  readonly producerId: string;
  readonly provider: BalanceProvider;
  readonly providerLabel: string;
  readonly displayName: string;
  readonly expectedIntervalSeconds: number;
  isEnabled(env: Env): boolean;
  pull(env: Env, sampledAt: string, fetchImpl?: typeof fetch): Promise<Array<BalanceSnapshotInput>>;
}

export const PULL_ADAPTERS: Record<BalanceProvider, PullAdapter> = {
  openrouter: openRouterAdapter,
  deepseek: deepSeekAdapter,
};

export const pullAdapters: ReadonlyArray<PullAdapter> = BALANCE_PLUGINS.map(
  (plugin) => PULL_ADAPTERS[plugin.id],
);
