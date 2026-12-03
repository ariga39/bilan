import type { SubscriptionPlugin } from "../types";

import { agyPlugin } from "./agy";
import { codexPlugin } from "./codex";
import { opencodePlugin } from "./opencode";

export const SUBSCRIPTION_PLUGINS = [codexPlugin, agyPlugin, opencodePlugin] as const;

export type QuotaSource = (typeof SUBSCRIPTION_PLUGINS)[number]["id"];
export type QuotaSourceSlug = (typeof SUBSCRIPTION_PLUGINS)[number]["slug"];

type SubscriptionPluginEntry = (typeof SUBSCRIPTION_PLUGINS)[number];
type WeeklyValuePlugin = Extract<
  SubscriptionPluginEntry,
  { readonly quota: { readonly supportsWeeklyValue: true } }
>;

export type WeeklyQuotaSource = WeeklyValuePlugin["id"];

function isWeeklyValuePlugin(plugin: SubscriptionPluginEntry): plugin is WeeklyValuePlugin {
  return plugin.quota.supportsWeeklyValue;
}

export const QUOTA_SOURCES: ReadonlyArray<QuotaSource> = SUBSCRIPTION_PLUGINS.map(
  (plugin) => plugin.id,
);
export const QUOTA_SOURCE_SLUGS: ReadonlyArray<QuotaSourceSlug> = SUBSCRIPTION_PLUGINS.map(
  (plugin) => plugin.slug,
);

export const WEEKLY_VALUE_SOURCES: ReadonlyArray<WeeklyQuotaSource> = SUBSCRIPTION_PLUGINS.flatMap(
  (plugin) => (isWeeklyValuePlugin(plugin) ? [plugin.id] : []),
);

export const SUPPORTED_RATE_PROVIDERS: ReadonlyArray<string> = [
  ...new Set(SUBSCRIPTION_PLUGINS.flatMap((plugin) => plugin.usage.rateProviders)),
];

const pluginsById = new Map<string, SubscriptionPlugin>(
  SUBSCRIPTION_PLUGINS.map((plugin) => [plugin.id, plugin]),
);
const pluginsBySlug = new Map<string, SubscriptionPlugin>(
  SUBSCRIPTION_PLUGINS.map((plugin) => [plugin.slug, plugin]),
);

export function subscriptionPlugin(source: string): SubscriptionPlugin | undefined {
  return pluginsById.get(source);
}

export function subscriptionPluginBySlug(slug: string): SubscriptionPlugin | undefined {
  return pluginsBySlug.get(slug);
}

export function isQuotaSource(value: unknown): value is QuotaSource {
  return typeof value === "string" && pluginsById.has(value);
}

export function isQuotaSourceSlug(value: unknown): value is QuotaSourceSlug {
  return typeof value === "string" && pluginsBySlug.has(value);
}

export function isWeeklyQuotaSource(value: unknown): value is WeeklyQuotaSource {
  return typeof value === "string" && WEEKLY_VALUE_SOURCES.some((source) => source === value);
}
