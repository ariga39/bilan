import type {
  BalancePlugin,
  BalanceProvider,
  QuotaSource,
  QuotaSubject,
  SubscriptionPlugin,
} from "@bilan/shared";
import type { LucideIcon } from "lucide-react";
import type { ComponentType } from "react";

export type OverviewQuotaSlotKind = "quota-hero" | "quota-wide";

export interface SubscriptionUsageAccent {
  readonly dot: string;
  readonly title: string;
  readonly accentLine: string;
}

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

export interface BalanceClientDescriptor {
  readonly plugin: BalancePlugin;
  readonly order: number;
  /** BalanceCard and BalanceHistoryChart read this metadata directly. */
  readonly accent: {
    readonly line: string;
    readonly title: string;
    readonly icon: string;
    readonly Icon: LucideIcon;
  };
}

export type SubscriptionClientDescriptorMap = Record<QuotaSource, SubscriptionClientDescriptor>;
export type BalanceClientDescriptorMap = Record<BalanceProvider, BalanceClientDescriptor>;
