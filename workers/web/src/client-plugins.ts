import { agyClientDescriptor } from "@bilan/agy/ui";
import { codexClientDescriptor } from "@bilan/codex/ui";
import { deepseekClientDescriptor } from "@bilan/deepseek/ui";
import { opencodeClientDescriptor } from "@bilan/opencode/ui";
import { openrouterClientDescriptor } from "@bilan/openrouter/ui";
import type {
  BalanceClientDescriptor,
  BalancePresentation,
  OverviewQuotaSlotKind,
  SubscriptionClientDescriptor,
  UsageSourcePresentation,
} from "@bilan/ui";

import { BALANCE_PROVIDERS, QUOTA_SOURCES, subscriptionPlugin } from "./plugins";
import type { BalanceProvider, QuotaSource } from "./plugins";

export const SUBSCRIPTION_CLIENT_DESCRIPTORS = {
  codex: codexClientDescriptor,
  agy: agyClientDescriptor,
  opencode: opencodeClientDescriptor,
} satisfies Record<QuotaSource, SubscriptionClientDescriptor>;

export const BALANCE_CLIENT_DESCRIPTORS = {
  openrouter: openrouterClientDescriptor,
  deepseek: deepseekClientDescriptor,
} satisfies Record<BalanceProvider, BalanceClientDescriptor>;

const subscriptionDescriptorsById = new Map<string, SubscriptionClientDescriptor>(
  Object.values(SUBSCRIPTION_CLIENT_DESCRIPTORS).map((descriptor) => [
    descriptor.plugin.id,
    descriptor,
  ]),
);
const balanceDescriptorsById = new Map<string, BalanceClientDescriptor>(
  Object.values(BALANCE_CLIENT_DESCRIPTORS).map((descriptor) => [descriptor.plugin.id, descriptor]),
);

export function overviewQuotaDescriptors(slot: OverviewQuotaSlotKind) {
  return Object.values(SUBSCRIPTION_CLIENT_DESCRIPTORS)
    .filter((descriptor) => descriptor.overviewQuota.slot === slot)
    .sort((left, right) => left.overviewQuota.order - right.overviewQuota.order);
}

export function quotaTabDescriptors() {
  return Object.values(SUBSCRIPTION_CLIENT_DESCRIPTORS).sort(
    (left, right) => left.quotas.order - right.quotas.order,
  );
}

/** Resolves the narrow display metadata consumed by `@bilan/ui` usage components. */
export function usagePresentation(source: string): UsageSourcePresentation | undefined {
  const plugin = subscriptionPlugin(source);
  const descriptor = subscriptionDescriptorsById.get(source);
  if (!plugin || !descriptor) {
    return undefined;
  }
  return {
    label: plugin.usageLabel,
    hasPerAccountUsage: plugin.usage.hasPerAccountUsage,
    order: descriptor.usage.order,
    accent: descriptor.usage.accent,
    coverageBasis: plugin.usage.coverageBasis,
    tokenAccounting: plugin.usage.tokenAccounting,
  };
}

export function balanceClientDescriptor(provider: string): BalanceClientDescriptor | undefined {
  return balanceDescriptorsById.get(provider);
}

/** Resolves the narrow display metadata consumed by `@bilan/ui` balance components. */
export function balancePresentation(provider: string): BalancePresentation | undefined {
  const descriptor = balanceClientDescriptor(provider);
  if (!descriptor) {
    return undefined;
  }
  return {
    label: descriptor.plugin.label,
    accent: descriptor.accent,
    reportsCumulativeUsage: descriptor.plugin.reportsCumulativeUsage,
  };
}

export { BALANCE_PROVIDERS, QUOTA_SOURCES };
