import type { BalancePlugin, QuotaSubject, SubscriptionPlugin } from "@bilan/shared";
import type { LucideIcon } from "lucide-react";
import type { ComponentType } from "react";

export type OverviewQuotaSlotKind = "quota-hero" | "quota-wide";

export interface SubscriptionUsageAccent {
  readonly dot: string;
  readonly title: string;
  readonly accentLine: string;
}

export type CoverageBasis = "columns" | "gaps";

/** Resolved, display-only metadata for one usage source. */
export interface UsageSourcePresentation {
  readonly label: string;
  readonly hasPerAccountUsage: boolean;
  readonly order: number;
  readonly accent: SubscriptionUsageAccent;
  readonly coverageBasis: CoverageBasis;
  readonly tokenAccounting: "cache-included" | "cache-separate";
}

export type UsagePresentationResolver = (source: string) => UsageSourcePresentation | undefined;

export interface SubscriptionClientDescriptor {
  readonly plugin: SubscriptionPlugin;
  /** Overview quota card registration for a real provider-specific component. */
  readonly overviewQuota: {
    readonly slot: OverviewQuotaSlotKind;
    readonly order: number;
    readonly Component: ComponentType<{ subjects: Array<QuotaSubject> }>;
  };
  /** Usage page styling metadata rendered directly by the shared Usage components. */
  readonly usage: {
    readonly order: number;
    readonly accent: SubscriptionUsageAccent;
  };
  /** /quotas/$source tab metadata rendered directly by the shared Quotas layout. */
  readonly quotas: {
    readonly order: number;
    readonly tabLabel: string;
  };
}

export interface BalanceAccent {
  readonly line: string;
  readonly title: string;
  readonly icon: string;
  readonly Icon: LucideIcon;
}

/** Resolved, display-only metadata for one balance provider. */
export interface BalancePresentation {
  readonly label: string;
  readonly accent: BalanceAccent;
  readonly reportsCumulativeUsage: boolean;
}

export interface BalanceClientDescriptor {
  readonly plugin: BalancePlugin;
  readonly order: number;
  /** BalanceCard and BalanceHistoryChart read this metadata directly. */
  readonly accent: BalanceAccent;
}

export type SubscriptionClientDescriptorMap = Record<string, SubscriptionClientDescriptor>;
export type BalanceClientDescriptorMap = Record<string, BalanceClientDescriptor>;
