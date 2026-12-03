import { agyPlugin } from "@bilan/agy";
import { codexPlugin } from "@bilan/codex";
import { deepseekPlugin } from "@bilan/deepseek";
import { opencodePlugin } from "@bilan/opencode";
import { openrouterPlugin } from "@bilan/openrouter";
import { createBalanceRegistry, createSubscriptionRegistry } from "@bilan/shared";

export const SUBSCRIPTION_PLUGINS = [codexPlugin, agyPlugin, opencodePlugin] as const;
export const subscriptionRegistry = createSubscriptionRegistry(SUBSCRIPTION_PLUGINS);

export type QuotaSource = (typeof SUBSCRIPTION_PLUGINS)[number]["id"];
export type QuotaSourceSlug = (typeof SUBSCRIPTION_PLUGINS)[number]["slug"];
export type WeeklyQuotaSource = (typeof subscriptionRegistry.weeklySources)[number];

export const QUOTA_SOURCES = subscriptionRegistry.sources;
export const QUOTA_SOURCE_SLUGS = subscriptionRegistry.slugs;
export const WEEKLY_VALUE_SOURCES = subscriptionRegistry.weeklySources;

export const BALANCE_PLUGINS = [openrouterPlugin, deepseekPlugin] as const;
export const balanceRegistry = createBalanceRegistry(BALANCE_PLUGINS);

export type BalanceProvider = (typeof BALANCE_PLUGINS)[number]["id"];
export const BALANCE_PROVIDERS = balanceRegistry.providers;

export const subscriptionPlugin = subscriptionRegistry.plugin;
export const subscriptionPluginBySlug = subscriptionRegistry.pluginBySlug;
export const isQuotaSource = subscriptionRegistry.isSource;
export const isQuotaSourceSlug = subscriptionRegistry.isSlug;
export const isWeeklyQuotaSource = subscriptionRegistry.isWeeklySource;

export const balancePlugin = balanceRegistry.plugin;
export const isBalanceProvider = balanceRegistry.isProvider;
