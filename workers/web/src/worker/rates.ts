import { modelRates, modelRateAliases } from "@bilan/shared/db";
import type { BilanDb } from "@bilan/shared/db";
import { bucketValue, rateSourcePriority, resolveRate } from "@bilan/shared/valuation";
import type { EffectiveRate, ValuationCounters } from "@bilan/shared/valuation";

import { subscriptionPlugin } from "../plugins";

export type ValueBucket = (
  bucket: ValuationCounters & { model: string; bucket_start: string; priceable_flag?: number },
) => {
  usd: number | null;
  missing: boolean;
  excluded?: true;
};

/** Load one rate book for a query. Each bucket is valued at its UTC bucket_start.
 * A matched rate with incomplete counters returns { usd: null, missing: false }.
 */
export async function loadRateBook(database: BilanDb): Promise<ValueBucket> {
  const [rateRows, aliasRows] = await Promise.all([
    database
      .select({
        provider: modelRates.provider,
        model: modelRates.model,
        effective_from: modelRates.effectiveFrom,
        source: modelRates.source,
        input_per_mtok: modelRates.inputPerMtok,
        output_per_mtok: modelRates.outputPerMtok,
        cache_read_per_mtok: modelRates.cacheReadPerMtok,
        cache_write_per_mtok: modelRates.cacheWritePerMtok,
      })
      .from(modelRates),
    database.select().from(modelRateAliases),
  ]);
  const versions = new Map<string, Array<EffectiveRate>>();
  for (const rate of rateRows) {
    const key = rate.provider + "/" + rate.model;
    const existing = versions.get(key);
    if (existing) {
      existing.push(rate);
    } else {
      versions.set(key, [rate]);
    }
  }
  for (const list of versions.values()) {
    list.sort(
      (a, b) =>
        Date.parse(a.effective_from) - Date.parse(b.effective_from) ||
        rateSourcePriority(b.source) - rateSourcePriority(a.source),
    );
  }
  const canonicalModels = new Map(
    aliasRows.map((row) => [row.provider + "/" + row.alias, row.canonicalModel]),
  );

  return (bucket) => {
    const plugin = subscriptionPlugin(bucket.source);
    const lookup = plugin?.usage.resolveRateModel(bucket.model) ?? null;
    if (lookup === null) {
      return { usd: null, missing: true };
    }
    // Bilan excludes sources/models explicitly outside API-equivalent valuation.
    if (plugin?.usage.isExcludedFromValuation(bucket.model)) {
      return { usd: 0, missing: false, excluded: true };
    }
    const { provider, model } = lookup;
    const canonical = canonicalModels.get(provider + "/" + model) ?? model;
    const rate = resolveRate(versions.get(provider + "/" + canonical) ?? [], bucket.bucket_start);
    if (!rate) {
      return { usd: null, missing: true };
    }
    if (bucket.priceable_flag !== undefined) {
      const read = Number(
        (rate.cache_read_per_mtok ?? rate.input_per_mtok) !== rate.input_per_mtok,
      );
      const write = Number(
        (rate.cache_write_per_mtok ?? rate.input_per_mtok) !== rate.input_per_mtok,
      );
      if ((bucket.priceable_flag & (1 << (read + 2 * write))) === 0) {
        return { usd: null, missing: false };
      }
    }
    return { usd: bucketValue(bucket, rate, plugin), missing: false };
  };
}
