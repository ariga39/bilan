import type { RateModelLookup, SubscriptionPlugin } from "@bilan/shared";

type AgyQuotaPool = "Gemini Models" | "Claude and GPT models";

const UNATTRIBUTED_ACCOUNTS = ["default", "unattributed"] as const;
const GEMINI_POOL: AgyQuotaPool = "Gemini Models";
const THIRD_PARTY_POOL: AgyQuotaPool = "Claude and GPT models";

function normalizeModel(rawModel: string): string {
  return rawModel.trim().toLowerCase();
}

export function agyRateModel(rawModel: string): RateModelLookup | null {
  const name = normalizeModel(rawModel).replace(/^(?:google|anthropic|openai)\//u, "");
  if (name.startsWith("gemini-")) {
    return { provider: "google", model: name.replace(/-(low|medium|high)$/u, "") };
  }
  if (name.startsWith("claude-")) {
    return { provider: "anthropic", model: name };
  }
  if (/^(?:gpt-|o\d)/u.test(name)) {
    return { provider: "openai", model: name };
  }
  return null;
}

function agyQuotaPool(model: string): AgyQuotaPool | null {
  const family = agyRateModel(model)?.provider;
  if (family === "google") {
    return GEMINI_POOL;
  }
  return family ? THIRD_PARTY_POOL : null;
}

function normalizeAgyUsage(usage: { model: string; effort: string }) {
  const match = /^(?:google\/)?(gemini-.+)-(low|medium|high)$/u.exec(normalizeModel(usage.model));
  if (!match) {
    return usage;
  }
  return { model: match[1] ?? usage.model, effort: usage.effort || match[2] || "" };
}

export const agyPlugin = {
  id: "agy",
  slug: "google",
  quotaLabel: "Google AI Subs",
  usageLabel: "AGY",
  accountPrefix: "Google",
  quota: {
    visibility: { kind: "always" },
    stripWindowLabel: false,
    supportsWeeklyValue: true,
    quotaPoolForModel: agyQuotaPool,
  },
  usage: {
    tokenAccounting: "cache-separate",
    cacheWritePolicy: "optional-null",
    coverageBasis: "columns",
    hasPerAccountUsage: true,
    unattributedAccounts: UNATTRIBUTED_ACCOUNTS,
    legacyUnattributedAccounts: UNATTRIBUTED_ACCOUNTS,
    rateProviders: ["google", "anthropic", "openai"],
    normalizeUsage: normalizeAgyUsage,
    isExcludedFromValuation: () => false,
    resolveRateModel: agyRateModel,
  },
} satisfies SubscriptionPlugin<"agy">;
