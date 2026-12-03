import type { BalanceClientDescriptor } from "@bilan/ui";
import { Sparkles } from "lucide-react";

import { openrouterPlugin } from "./index";

export const openrouterClientDescriptor = {
  plugin: openrouterPlugin,
  order: 0,
  accent: {
    line: "var(--chart-1)",
    title: "text-violet-200",
    icon: "border-violet-400/35 bg-violet-500/15",
    Icon: Sparkles,
  },
} satisfies BalanceClientDescriptor;
