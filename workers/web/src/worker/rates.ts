import {
  bucketValue,
  modelForRate,
  rateSourcePriority,
  resolveRate,
} from "@bilan/shared/valuation";
import type { EffectiveRate, ValuationCounters } from "@bilan/shared/valuation";
import type { D1Database } from "@cloudflare/workers-types";

interface RateRow extends EffectiveRate {
  provider: string;
  model: string;
}

interface AliasRow {
  provider: string;
  alias: string;
  canonical_model: string;
}

export type ValueBucket = (bucket: ValuationCounters & { model: string; bucket_start: string }) => {
  usd: number | null;
  missing: boolean;
};

/** Load one rate book for a query. Each bucket is valued at its UTC bucket_start.
 * A matched rate with incomplete counters returns { usd: null, missing: false }.
 */
export async function loadRateBook(db: D1Database): Promise<ValueBucket> {
  const rates = db.prepare(
    `SELECT provider, model, effective_from, source, input_per_mtok, output_per_mtok,
            cache_read_per_mtok, cache_write_per_mtok FROM model_rates`,
  );
  const aliases = db.prepare("SELECT provider, alias, canonical_model FROM model_rate_aliases");
  const [rateRows, aliasRows] = await Promise.all([rates.all<RateRow>(), aliases.all<AliasRow>()]);
  const versions = new Map<string, Array<EffectiveRate>>();
  for (const rate of rateRows.results) {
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
    aliasRows.results.map((row) => [row.provider + "/" + row.alias, row.canonical_model]),
  );

  return (bucket) => {
    const lookup = modelForRate(bucket.source, bucket.model);
    if (lookup === null) {
      return { usd: null, missing: true };
    }
    const { provider, model } = lookup;
    const canonical = canonicalModels.get(provider + "/" + model) ?? model;
    const rate = resolveRate(versions.get(provider + "/" + canonical) ?? [], bucket.bucket_start);
    return rate ? { usd: bucketValue(bucket, rate), missing: false } : { usd: null, missing: true };
  };
}
