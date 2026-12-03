import { PullError } from "@bilan/shared/pull";
import { z } from "zod";

import { pullSuccessStatement, recordPullError } from "./db";
import { subscriptionRegistry } from "./plugins";
import type { Env } from "./types";

export const MODEL_RATES_CRON = "0 0 * * *";
const producer = {
  producerId: "pull-model-rates",
  provider: "models.dev",
  displayName: "Model pricing",
  expectedIntervalSeconds: 86_400,
} as const;
const providers = subscriptionRegistry.rateProviders;
const objectSchema = z.record(z.string(), z.unknown());
const providerSchema = z.object({ models: objectSchema });
const unitPrice = z.number().nonnegative();
const modelSchema = z.object({
  cost: z.object({
    input: unitPrice,
    output: unitPrice,
    cache_read: unitPrice.nullish(),
    cache_write: unitPrice.nullish(),
  }),
});

async function fetchRates(fetchImpl: typeof fetch) {
  const response = await fetchImpl("https://models.dev/api.json", {
    headers: { accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new PullError(`models.dev request failed (HTTP ${response.status})`);
  }
  const body = objectSchema.safeParse(await response.json());
  if (!body.success) {
    throw new PullError("models.dev response contained no supported model prices");
  }
  const rates = new Map<string, [string, string, number, number, number | null, number | null]>();
  for (const provider of providers) {
    const parsed = providerSchema.safeParse(body.data[provider]);
    if (!parsed.success) {
      continue;
    }
    for (const [rawModel, details] of Object.entries(parsed.data.models)) {
      const model = rawModel.trim().toLowerCase();
      const parsedModel = modelSchema.safeParse(details);
      if (model && parsedModel.success) {
        const { input, output, cache_read, cache_write } = parsedModel.data.cost;
        rates.set(provider + "/" + model, [
          provider,
          model,
          input,
          output,
          cache_read ?? null,
          cache_write ?? null,
        ]);
      }
    }
  }
  if (rates.size === 0) {
    throw new PullError("models.dev response contained no supported model prices");
  }
  return [...rates.values()];
}

// Compare the feed to its last rate, using a manual rate only when it is the only baseline.
// Doing the comparison in the write transaction keeps concurrent deliveries idempotent.
const INSERT_CHANGED_RATES = `
  WITH incoming AS (
    SELECT value ->> 0 AS provider, value ->> 1 AS model, value ->> 2 AS input,
           value ->> 3 AS output, value ->> 4 AS cache_read, value ->> 5 AS cache_write
    FROM json_each(?1)
  )
  INSERT INTO model_rates (provider, model, effective_from, source, input_per_mtok,
                           output_per_mtok, cache_read_per_mtok, cache_write_per_mtok, updated_at)
  SELECT incoming.provider, incoming.model, ?2, 'models.dev',
         incoming.input, incoming.output, incoming.cache_read, incoming.cache_write, ?3
  FROM incoming
  LEFT JOIN model_rates AS previous ON previous.rowid = (
    SELECT rowid FROM model_rates
    WHERE provider = incoming.provider AND model = incoming.model
      AND julianday(effective_from) <= julianday(?2)
    ORDER BY (source = 'manual'), julianday(effective_from) DESC, (source = 'models.dev') DESC
    LIMIT 1
  )
  WHERE NOT EXISTS (
    SELECT 1 FROM producers WHERE producer_id = ?4 AND last_attempt_at > ?2
  )
    AND (previous.rowid IS NULL OR previous.input_per_mtok IS NOT incoming.input
         OR previous.output_per_mtok IS NOT incoming.output
         OR previous.cache_read_per_mtok IS NOT incoming.cache_read
         OR previous.cache_write_per_mtok IS NOT incoming.cache_write)
  ON CONFLICT (provider, model, effective_from, source) DO NOTHING
`;

export async function syncModelRates(env: Env, sampledAt: string, fetchImpl: typeof fetch) {
  let rates: Awaited<ReturnType<typeof fetchRates>>;
  try {
    rates = await fetchRates(fetchImpl);
  } catch (error) {
    await recordPullError(
      env,
      producer,
      sampledAt,
      error instanceof PullError ? error.message : "models.dev request or response parsing failed",
    );
    return;
  }
  try {
    await env.DB.batch([
      env.DB.prepare(INSERT_CHANGED_RATES).bind(
        JSON.stringify(rates),
        sampledAt,
        new Date().toISOString(),
        producer.producerId,
      ),
      pullSuccessStatement(env, producer, sampledAt),
    ]);
  } catch {
    await recordPullError(env, producer, sampledAt, "Model pricing storage write failed");
  }
}
