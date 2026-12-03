import { balancePlugin } from "@bilan/shared";
import { z } from "zod";

import { requestJson } from "./http";
import type { PullAdapter } from "./registry";

const plugin = balancePlugin("openrouter");
if (plugin === undefined) {
  throw new Error("OpenRouter balance plugin is not registered");
}

const OPENROUTER_CREDITS_URL = "https://openrouter.ai/api/v1/credits";

const creditsSchema = z.object({
  data: z.object({
    total_credits: z.number().finite(),
    total_usage: z.number().finite(),
  }),
});

export const openRouterAdapter: PullAdapter = {
  producerId: plugin.producerId,
  provider: "openrouter",
  providerLabel: plugin.label,
  displayName: plugin.displayName,
  expectedIntervalSeconds: plugin.expectedIntervalSeconds,
  isEnabled: (env) => (env.OPENROUTER_API_KEY ?? "") !== "",
  async pull(env, sampledAt, fetchImpl = fetch) {
    const apiKey = env.OPENROUTER_API_KEY ?? "";
    const credits = await requestJson(
      OPENROUTER_CREDITS_URL,
      apiKey,
      plugin.label,
      creditsSchema,
      "OpenRouter response missing credit fields",
      fetchImpl,
    );

    return [
      {
        provider: "openrouter",
        account: "default",
        currency: "USD",
        sampled_at: sampledAt,
        total_balance: credits.data.total_credits - credits.data.total_usage,
        topped_up_balance: null,
        granted_balance: null,
        cumulative_usage: credits.data.total_usage,
        credit_limit: credits.data.total_credits,
        is_available: null,
      },
    ];
  },
};
