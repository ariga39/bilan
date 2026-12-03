import type { BalancePlugin } from "@bilan/shared";

export const openrouterPlugin = {
  id: "openrouter",
  label: "OpenRouter",
  producerId: "pull-openrouter",
  displayName: "OpenRouter balance",
  expectedIntervalSeconds: 1800,
  reportsCumulativeUsage: true,
} satisfies BalancePlugin<"openrouter">;
