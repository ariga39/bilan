import { SUBSCRIPTION_PLUGINS } from "@bilan/shared";
import { usageBuckets } from "@bilan/shared/db";
import { and, eq, notInArray, or } from "drizzle-orm";

function legacyExclusions(plugin: (typeof SUBSCRIPTION_PLUGINS)[number]): ReadonlyArray<string> {
  return "legacyUnattributedAccounts" in plugin.usage
    ? (plugin.usage.legacyUnattributedAccounts ?? [])
    : [];
}

/** Sources with per-account usage attribution, excluding legacy placeholder accounts. */
export const accountUsageFilter = or(
  ...SUBSCRIPTION_PLUGINS.filter((plugin) => plugin.usage.hasPerAccountUsage).map((plugin) => {
    const excluded = legacyExclusions(plugin);
    return and(
      eq(usageBuckets.source, plugin.id),
      excluded.length === 0 ? undefined : notInArray(usageBuckets.account, [...excluded]),
    );
  }),
);
