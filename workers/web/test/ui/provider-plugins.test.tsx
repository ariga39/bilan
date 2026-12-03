import { BALANCE_PROVIDERS, QUOTA_SOURCES } from "@bilan/shared";
import { describe, expect, it } from "vitest";

import { BALANCE_CLIENT_DESCRIPTORS } from "@/plugins/balances";
import { SUBSCRIPTION_CLIENT_DESCRIPTORS, overviewQuotaDescriptors } from "@/plugins/subscriptions";
import { quotaTabDescriptors } from "@/plugins/subscriptions-meta";
import { sourceAccent } from "@/components/usage-tables";
import { sourceLabel } from "@/lib/usage";
import { overallCoverageBasis } from "@/lib/usage-summary";

describe("client provider descriptors", () => {
  it("registers exactly one descriptor for every domain provider", () => {
    expect(Object.keys(SUBSCRIPTION_CLIENT_DESCRIPTORS).sort()).toEqual([...QUOTA_SOURCES].sort());
    expect(Object.keys(BALANCE_CLIENT_DESCRIPTORS).sort()).toEqual([...BALANCE_PROVIDERS].sort());
  });

  it("registers the existing quota cards into hero and wide slots in display order", () => {
    expect(overviewQuotaDescriptors("quota-hero").map((item) => item.plugin.id)).toEqual([
      "codex",
      "agy",
    ]);
    expect(overviewQuotaDescriptors("quota-wide").map((item) => item.plugin.id)).toEqual([
      "opencode",
    ]);
    for (const descriptor of Object.values(SUBSCRIPTION_CLIENT_DESCRIPTORS)) {
      expect(descriptor.overviewQuota.Component).toBeTypeOf("function");
    }
  });

  it("derives quota tabs and labels from the descriptor registry", () => {
    expect(quotaTabDescriptors().map((item) => [item.plugin.slug, item.quotas.tabLabel])).toEqual([
      ["google", "Google"],
      ["chatgpt", "ChatGPT"],
      ["opencode", "OpenCode Go"],
    ]);
    expect(SUBSCRIPTION_CLIENT_DESCRIPTORS.codex.plugin.quotaLabel).toBe("ChatGPT Subs");
  });

  it("keeps existing labels, accents, and coverage behavior for known and unknown sources", () => {
    expect(sourceLabel("codex", "ChatGPT#1")).toBe("Codex · ChatGPT#1");
    expect(sourceLabel("agy", "Google#1")).toBe("AGY · Google#1");
    expect(sourceLabel("opencode", "Go#1")).toBe("OpenCode Go");
    expect(sourceLabel("future-source", "public")).toBe("future-source");

    expect(sourceAccent("codex").title).toBe("text-starlight-codex");
    expect(sourceAccent("opencode").title).toBe("text-starlight-opencode");
    expect(sourceAccent("agy").title).toBe("text-starlight-lilac");
    expect(sourceAccent("future-source").title).toBe("text-starlight-lilac");

    expect(overallCoverageBasis("opencode")).toBe("gaps");
    expect(overallCoverageBasis("codex")).toBe("columns");
    expect(overallCoverageBasis("future-source")).toBe("columns");
  });
});
