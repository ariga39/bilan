import type { BalancePlugin } from "@bilan/shared";

export const deepseekPlugin = {
  id: "deepseek",
  label: "DeepSeek",
  producerId: "pull-deepseek",
  displayName: "DeepSeek balance",
  expectedIntervalSeconds: 1800,
  reportsCumulativeUsage: false,
} satisfies BalancePlugin<"deepseek">;
