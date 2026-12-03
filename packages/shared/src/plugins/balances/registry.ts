import type { BalancePlugin } from "../types";

import { deepseekPlugin } from "./deepseek";
import { openrouterPlugin } from "./openrouter";

export const BALANCE_PLUGINS = [openrouterPlugin, deepseekPlugin] as const;

export type BalanceProvider = (typeof BALANCE_PLUGINS)[number]["id"];

export const BALANCE_PROVIDERS = BALANCE_PLUGINS.map(
  (plugin) => plugin.id,
) as ReadonlyArray<BalanceProvider>;

const pluginsById = new Map<string, BalancePlugin>(
  BALANCE_PLUGINS.map((plugin) => [plugin.id, plugin]),
);

export function balancePlugin(provider: string): BalancePlugin | undefined {
  return pluginsById.get(provider);
}

export function isBalanceProvider(value: unknown): value is BalanceProvider {
  return typeof value === "string" && pluginsById.has(value);
}
