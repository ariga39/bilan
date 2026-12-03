import { agyPlugin, codexPlugin, opencodePlugin } from "@bilan/shared";
import type { QuotaSource } from "@bilan/shared";
import type { SubscriptionClientDescriptor, UsageSourcePresentation } from "@bilan/ui";

export interface SubscriptionPresentationDescriptor {
  readonly plugin: SubscriptionClientDescriptor["plugin"];
  readonly usage: SubscriptionClientDescriptor["usage"];
  readonly quotas: SubscriptionClientDescriptor["quotas"];
}

export type SubscriptionPresentationDescriptorMap = Record<
  QuotaSource,
  SubscriptionPresentationDescriptor
>;

export const SUBSCRIPTION_PRESENTATIONS = {
  codex: {
    plugin: codexPlugin,
    usage: {
      order: 1,
      accent: {
        dot: "bg-starlight-blush shadow-[0_0_8px_rgba(244,114,182,0.75)]",
        title: "text-starlight-codex",
        accentLine: "from-starlight-rose/60 via-starlight-violet/45 to-transparent",
      },
    },
    quotas: {
      order: 1,
      tabLabel: "ChatGPT",
    },
  },
  agy: {
    plugin: agyPlugin,
    usage: {
      order: 0,
      accent: {
        dot: "bg-starlight-arcane shadow-[0_0_8px_rgba(192,132,252,0.75)]",
        title: "text-starlight-lilac",
        accentLine: "from-starlight-arcane/60 via-starlight-violet/40 to-transparent",
      },
    },
    quotas: {
      order: 0,
      tabLabel: "Google",
    },
  },
  opencode: {
    plugin: opencodePlugin,
    usage: {
      order: 2,
      accent: {
        dot: "bg-starlight-amber shadow-[0_0_8px_rgba(252,211,77,0.75)]",
        title: "text-starlight-opencode",
        accentLine: "from-starlight-amber/60 via-starlight-opencode/45 to-transparent",
      },
    },
    quotas: {
      order: 2,
      tabLabel: "OpenCode Go",
    },
  },
} satisfies SubscriptionPresentationDescriptorMap;

const presentationsById = new Map<string, SubscriptionPresentationDescriptor>(
  Object.values(SUBSCRIPTION_PRESENTATIONS).map((presentation) => [
    presentation.plugin.id,
    presentation,
  ]),
);

export function subscriptionPresentation(
  source: string,
): SubscriptionPresentationDescriptor | undefined {
  return presentationsById.get(source);
}

/** Resolves the narrow display metadata consumed by `@bilan/ui` usage components. */
export function usagePresentation(source: string): UsageSourcePresentation | undefined {
  const presentation = subscriptionPresentation(source);
  if (!presentation) {
    return undefined;
  }
  return {
    label: presentation.plugin.usageLabel,
    hasPerAccountUsage: presentation.plugin.usage.hasPerAccountUsage,
    order: presentation.usage.order,
    accent: presentation.usage.accent,
    coverageBasis: presentation.plugin.usage.coverageBasis,
  };
}

export function quotaTabDescriptors() {
  return Object.values(SUBSCRIPTION_PRESENTATIONS).sort(
    (left, right) => left.quotas.order - right.quotas.order,
  );
}
