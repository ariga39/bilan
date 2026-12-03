import { deepseekPlugin, openrouterPlugin } from "@bilan/shared";
import { Sparkles, Waves } from "lucide-react";

import type { BalanceClientDescriptor, BalanceClientDescriptorMap } from "./types";

export const BALANCE_CLIENT_DESCRIPTORS = {
  openrouter: {
    plugin: openrouterPlugin,
    order: 0,
    accent: {
      line: "var(--chart-1)",
      title: "text-violet-200",
      icon: "border-violet-400/35 bg-violet-500/15",
      Icon: Sparkles,
    },
  },
  deepseek: {
    plugin: deepseekPlugin,
    order: 1,
    accent: {
      line: "var(--chart-1)",
      title: "text-sky-200",
      icon: "border-sky-400/35 bg-sky-500/15",
      Icon: Waves,
    },
  },
} satisfies BalanceClientDescriptorMap;

const descriptorsById = new Map<string, BalanceClientDescriptor>(
  Object.values(BALANCE_CLIENT_DESCRIPTORS).map((descriptor) => [descriptor.plugin.id, descriptor]),
);

export function balanceClientDescriptor(provider: string): BalanceClientDescriptor | undefined {
  return descriptorsById.get(provider);
}
