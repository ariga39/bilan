import type { RateModelLookup, SubscriptionPlugin } from "@bilan/shared";

const UNATTRIBUTED_ACCOUNTS = ["default", "unattributed"] as const;

function normalizeModel(rawModel: string): string {
  return rawModel.trim().toLowerCase();
}

function resolveCodexRateModel(rawModel: string): RateModelLookup {
  const model = normalizeModel(rawModel);
  const prefix = "openai/";
  return {
    provider: "openai",
    model: model.startsWith(prefix) ? model.slice(prefix.length) : model,
  };
}

export const codexPlugin = {
  id: "codex",
  slug: "chatgpt",
  quotaLabel: "ChatGPT Subs",
  usageLabel: "Codex",
  accountPrefix: "ChatGPT",
  quota: {
    visibility: { kind: "always" },
    stripWindowLabel: false,
    supportsWeeklyValue: true,
  },
  usage: {
    tokenAccounting: "cache-included",
    cacheWritePolicy: "required",
    coverageBasis: "columns",
    hasPerAccountUsage: true,
    unattributedAccounts: UNATTRIBUTED_ACCOUNTS,
    legacyUnattributedAccounts: UNATTRIBUTED_ACCOUNTS,
    rateProviders: ["openai"],
    isExcludedFromValuation: (rawModel) =>
      resolveCodexRateModel(rawModel).model === "codex-auto-review",
    resolveRateModel: resolveCodexRateModel,
  },
} satisfies SubscriptionPlugin<"codex">;
