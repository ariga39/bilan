import type { RateModelLookup, SubscriptionPlugin } from "@bilan/shared";

function resolveOpenCodeRateModel(rawModel: string): RateModelLookup {
  const model = rawModel.trim().toLowerCase();
  const prefix = "opencode-go/";
  return {
    provider: "opencode-go",
    model: model.startsWith(prefix) ? model.slice(prefix.length) : model,
  };
}

export const opencodePlugin = {
  id: "opencode",
  slug: "opencode",
  quotaLabel: "OpenCode Go",
  usageLabel: "OpenCode Go",
  accountPrefix: "Go",
  quota: {
    visibility: { kind: "active-window", maxAgeMs: 7 * 86_400_000 },
    stripWindowLabel: true,
    supportsWeeklyValue: false,
  },
  usage: {
    tokenAccounting: "cache-included",
    cacheWritePolicy: "use-reported",
    coverageBasis: "gaps",
    hasPerAccountUsage: true,
    unattributedAccounts: ["default"],
    legacyUnattributedAccounts: ["default"],
    rateProviders: ["opencode-go"],
    isExcludedFromValuation: () => false,
    resolveRateModel: resolveOpenCodeRateModel,
  },
} satisfies SubscriptionPlugin<"opencode">;
