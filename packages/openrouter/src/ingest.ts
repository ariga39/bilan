import { requestJson } from "@bilan/shared/pull";
import type { PullAdapter } from "@bilan/shared/pull";
import { z } from "zod";

import { openrouterPlugin } from "./index";

const OPENROUTER_CREDITS_URL = "https://openrouter.ai/api/v1/credits";

const creditsSchema = z.object({
  data: z.object({
    total_credits: z.number().finite(),
    total_usage: z.number().finite(),
  }),
});

export const openRouterPullAdapter: PullAdapter = {
  producerId: openrouterPlugin.producerId,
  provider: "openrouter",
  providerLabel: openrouterPlugin.label,
  displayName: openrouterPlugin.displayName,
  expectedIntervalSeconds: openrouterPlugin.expectedIntervalSeconds,
  async pull(apiKey, sampledAt, fetchImpl = fetch) {
    const credits = await requestJson(
      OPENROUTER_CREDITS_URL,
      apiKey,
      openrouterPlugin.label,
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
