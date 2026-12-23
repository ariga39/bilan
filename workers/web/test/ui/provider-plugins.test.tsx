import { overallCoverageBasis, sourceAccent, sourceLabel } from "@bilan/ui";
import { describe, expect, it } from "vitest";

import {
  BALANCE_CLIENT_DESCRIPTORS,
  SUBSCRIPTION_CLIENT_DESCRIPTORS,
  overviewQuotaDescriptors,
  quotaTabDescriptors,
  usagePresentation,
} from "../../src/client-plugins";
import { BALANCE_PROVIDERS, QUOTA_SOURCES } from "../../src/plugins";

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
    expect(sourceLabel("codex", "ChatGPT#1", usagePresentation("codex"))).toBe("Codex · ChatGPT#1");
    expect(sourceLabel("agy", "Google#1", usagePresentation("agy"))).toBe("AGY · Google#1");
    expect(sourceLabel("opencode", "Go#1", usagePresentation("opencode"))).toBe(
      "OpenCode Go · Go#1",
    );
    expect(sourceLabel("opencode", null, usagePresentation("opencode"))).toBe("OpenCode Go");
    expect(sourceLabel("future-source", "public", usagePresentation("future-source"))).toBe(
      "future-source",
    );

    expect(sourceAccent("codex", usagePresentation).title).toBe("text-starlight-codex");
    expect(sourceAccent("opencode", usagePresentation).title).toBe("text-starlight-opencode");
    expect(sourceAccent("agy", usagePresentation).title).toBe("text-starlight-lilac");
    expect(sourceAccent("future-source", usagePresentation).title).toBe("text-starlight-lilac");

    expect(overallCoverageBasis(usagePresentation("opencode"))).toBe("gaps");
    expect(overallCoverageBasis(usagePresentation("codex"))).toBe("columns");
    expect(overallCoverageBasis(usagePresentation("future-source"))).toBe("columns");
  });
});
