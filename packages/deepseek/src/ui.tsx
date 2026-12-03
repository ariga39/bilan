import type { BalanceClientDescriptor } from "@bilan/ui";
import { Waves } from "lucide-react";

import { deepseekPlugin } from "./index";

export const deepseekClientDescriptor = {
  plugin: deepseekPlugin,
  order: 1,
  accent: {
    line: "var(--chart-1)",
    title: "text-sky-200",
    icon: "border-sky-400/35 bg-sky-500/15",
    Icon: Waves,
  },
} satisfies BalanceClientDescriptor;
