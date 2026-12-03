import { inputIncludingCache } from "./index";
import type { UsageCounters } from "./index";
import type { RateModelLookup, SubscriptionPlugin } from "./plugin-types";

export interface ModelRate {
  input_per_mtok: number;
  output_per_mtok: number;
  cache_read_per_mtok: number | null;
  cache_write_per_mtok: number | null;
}

export interface EffectiveRate extends ModelRate {
  effective_from: string;
  source: string;
}

export type ValuationCounters = { source: string } & Pick<
  UsageCounters,
  | "unit_count"
  | "input_tokens"
  | "input_counted"
  | "cached_tokens"
  | "cached_counted"
  | "cache_write_tokens"
  | "cache_write_counted"
  | "output_tokens"
  | "output_counted"
>;

export function modelForRate(
  plugin: SubscriptionPlugin | undefined,
  rawModel: string,
): RateModelLookup | null {
  return plugin?.usage.resolveRateModel(rawModel) ?? null;
}

export function rateSourcePriority(source: string): number {
  return source === "manual" ? 2 : source === "models.dev" ? 1 : 0;
}

/** Versions are sorted by date ascending and source priority descending for ties. */
export function resolveRate(
  versions: ReadonlyArray<EffectiveRate>,
  bucketStart: string,
): ModelRate | undefined {
  const bucketTime = Date.parse(bucketStart);
  let latest: EffectiveRate | undefined;
  let manual: EffectiveRate | undefined;
  for (const version of versions) {
    const effective = Date.parse(version.effective_from);
    if (effective > bucketTime) {
      break;
    }
    if (!latest || effective > Date.parse(latest.effective_from)) {
      latest = version;
    }
    if (version.source === "manual") {
      manual = version;
    }
  }
  return manual ?? latest ?? versions[0];
}

export function bucketValue(
  row: ValuationCounters,
  rate: ModelRate,
  plugin: SubscriptionPlugin | undefined,
): number | null {
  const { input_tokens: rawInput, output_tokens: output, cached_tokens: cached } = row;
  const input = inputIncludingCache(rawInput, cached, plugin?.usage.tokenAccounting);
  if (
    input === null ||
    output === null ||
    row.input_counted !== row.unit_count ||
    row.output_counted !== row.unit_count
  ) {
    return null;
  }
  const readRate = rate.cache_read_per_mtok ?? rate.input_per_mtok;
  const writeRate = rate.cache_write_per_mtok ?? rate.input_per_mtok;
  if (
    (plugin?.usage.tokenAccounting === "cache-separate" || readRate !== rate.input_per_mtok) &&
    (cached === null || row.cached_counted !== row.unit_count)
  ) {
    return null;
  }
  const writes = row.cache_write_tokens;
  switch (plugin?.usage.cacheWritePolicy ?? "required") {
    case "required":
      if (
        writeRate !== rate.input_per_mtok &&
        (writes === null || row.cache_write_counted !== row.unit_count)
      ) {
        return null;
      }
      break;
    case "optional-null":
      if (
        writes !== null &&
        writeRate !== rate.input_per_mtok &&
        row.cache_write_counted !== row.unit_count
      ) {
        return null;
      }
      break;
    case "use-reported":
      break;
  }
  const read = readRate === rate.input_per_mtok ? 0 : (cached ?? 0);
  const write = writeRate === rate.input_per_mtok ? 0 : (writes ?? 0);
  if (read + write > input) {
    return null;
  }
  return (
    ((input - read - write) * rate.input_per_mtok +
      read * readRate +
      write * writeRate +
      output * rate.output_per_mtok) /
    1_000_000
  );
}
