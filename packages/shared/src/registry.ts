import type { BalancePlugin, SubscriptionPlugin } from "./plugin-types";

export type SubscriptionPluginLookup = (source: string) => SubscriptionPlugin | undefined;
export type BalancePluginLookup = (provider: string) => BalancePlugin | undefined;

/**
 * Builds the application-owned subscription registry from its concrete plugin
 * list. The source, slug, and weekly-source unions are derived from the plugins,
 * so adding or removing a provider is a compile-time change at the assembly
 * boundary rather than a literal maintained inside shared code.
 */
export function createSubscriptionRegistry<const Plugins extends ReadonlyArray<SubscriptionPlugin>>(
  plugins: Plugins,
) {
  type Source = Plugins[number]["id"];
  type Slug = Plugins[number]["slug"];
  type WeeklySource = Extract<
    Plugins[number],
    { readonly quota: { readonly supportsWeeklyValue: true } }
  >["id"];

  const sources = plugins.map((plugin) => plugin.id) as ReadonlyArray<Source>;
  const slugs = plugins.map((plugin) => plugin.slug) as ReadonlyArray<Slug>;
  const weeklySources = plugins.flatMap((plugin) =>
    plugin.quota.supportsWeeklyValue ? [plugin.id as WeeklySource] : [],
  ) as ReadonlyArray<WeeklySource>;
  const rateProviders = [
    ...new Set(plugins.flatMap((plugin) => plugin.usage.rateProviders)),
  ] as ReadonlyArray<string>;

  const byId = new Map<string, SubscriptionPlugin>(plugins.map((plugin) => [plugin.id, plugin]));
  const bySlug = new Map<string, SubscriptionPlugin>(
    plugins.map((plugin) => [plugin.slug, plugin]),
  );

  return {
    plugins,
    sources,
    slugs,
    weeklySources,
    rateProviders,
    plugin: (source: string): SubscriptionPlugin | undefined => byId.get(source),
    pluginBySlug: (slug: string): SubscriptionPlugin | undefined => bySlug.get(slug),
    isSource: (value: unknown): value is Source => typeof value === "string" && byId.has(value),
    isSlug: (value: unknown): value is Slug => typeof value === "string" && bySlug.has(value),
    isWeeklySource: (value: unknown): value is WeeklySource =>
      typeof value === "string" && weeklySources.some((source) => source === value),
  };
}

/**
 * Builds the application-owned balance registry from its concrete plugin list.
 * The provider union is derived from the plugins for exhaustive pull and UI maps.
 */
export function createBalanceRegistry<const Plugins extends ReadonlyArray<BalancePlugin>>(
  plugins: Plugins,
) {
  type Provider = Plugins[number]["id"];

  const providers = plugins.map((plugin) => plugin.id) as ReadonlyArray<Provider>;
  const byId = new Map<string, BalancePlugin>(plugins.map((plugin) => [plugin.id, plugin]));

  return {
    plugins,
    providers,
    plugin: (provider: string): BalancePlugin | undefined => byId.get(provider),
    isProvider: (value: unknown): value is Provider => typeof value === "string" && byId.has(value),
  };
}
