import type { OverviewQuotaSlotKind, SubscriptionClientDescriptorMap } from "@bilan/ui";

import { ChatGPTSubsCard, GoogleAISubsCard, OpenCodeOverview } from "@/components/quota-cards";

import { SUBSCRIPTION_PRESENTATIONS } from "./subscriptions-meta";

export const SUBSCRIPTION_CLIENT_DESCRIPTORS = {
  codex: {
    ...SUBSCRIPTION_PRESENTATIONS.codex,
    overviewQuota: {
      slot: "quota-hero",
      order: 0,
      Component: ChatGPTSubsCard,
    },
  },
  agy: {
    ...SUBSCRIPTION_PRESENTATIONS.agy,
    overviewQuota: {
      slot: "quota-hero",
      order: 1,
      Component: GoogleAISubsCard,
    },
  },
  opencode: {
    ...SUBSCRIPTION_PRESENTATIONS.opencode,
    overviewQuota: {
      slot: "quota-wide",
      order: 0,
      Component: OpenCodeOverview,
    },
  },
} satisfies SubscriptionClientDescriptorMap;

export function overviewQuotaDescriptors(slot: OverviewQuotaSlotKind) {
  return Object.values(SUBSCRIPTION_CLIENT_DESCRIPTORS)
    .filter((descriptor) => descriptor.overviewQuota.slot === slot)
    .sort((left, right) => left.overviewQuota.order - right.overviewQuota.order);
}
