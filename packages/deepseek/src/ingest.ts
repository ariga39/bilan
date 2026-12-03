import { requestJson } from "@bilan/shared/pull";
import type { PullAdapter } from "@bilan/shared/pull";
import { z } from "zod";

import { deepseekPlugin } from "./index";

const DEEPSEEK_BALANCE_URL = "https://api.deepseek.com/user/balance";

const decimal = z
  .union([z.number(), z.string().trim().min(1)])
  .transform(Number)
  .pipe(z.number().finite());

const optionalDecimal = decimal
  .nullable()
  .optional()
  .transform((value) => value ?? null);

const balanceSchema = z.object({
  is_available: z.boolean().optional(),
  balance_infos: z
    .array(
      z.object({
        currency: z.string().regex(/^[A-Za-z]{3}$/u),
        total_balance: decimal,
        topped_up_balance: optionalDecimal,
        granted_balance: optionalDecimal,
      }),
    )
    .min(1),
});

export const deepSeekPullAdapter: PullAdapter = {
  producerId: deepseekPlugin.producerId,
  provider: "deepseek",
  providerLabel: deepseekPlugin.label,
  displayName: deepseekPlugin.displayName,
  expectedIntervalSeconds: deepseekPlugin.expectedIntervalSeconds,
  async pull(apiKey, sampledAt, fetchImpl = fetch) {
    const balance = await requestJson(
      DEEPSEEK_BALANCE_URL,
      apiKey,
      deepseekPlugin.label,
      balanceSchema,
      "DeepSeek response contained an invalid balance",
      fetchImpl,
    );
    const isAvailable = balance.is_available ?? null;

    return balance.balance_infos.map((info) => ({
      provider: "deepseek",
      account: "default",
      currency: info.currency.toUpperCase(),
      sampled_at: sampledAt,
      total_balance: info.total_balance,
      topped_up_balance: info.topped_up_balance,
      granted_balance: info.granted_balance,
      cumulative_usage: null,
      credit_limit: null,
      is_available: isAvailable,
    }));
  },
};
