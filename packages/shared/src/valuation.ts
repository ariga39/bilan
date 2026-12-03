import { inputIncludingCache } from "./index";
import type { UsageCounters } from "./index";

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

export function modelForRate(source: string, rawModel: string) {
  const model = rawModel.trim().toLowerCase();
  if (source === "agy") {
    const name = model.replace(/^(?:google|anthropic|openai)\//u, "");
    if (name.startsWith("gemini-")) {
      return { provider: "google", model: name.replace(/-(low|medium|high)$/u, "") };
    }
    if (name.startsWith("claude-")) {
      return { provider: "anthropic", model: name };
    }
    if (/^(?:gpt-|o\d)/u.test(name)) {
      return { provider: "openai", model: name };
    }
    return null;
  }
  const provider = source === "codex" ? "openai" : source === "opencode" ? "opencode-go" : null;
  if (provider === null) {
    return null;
  }
  const prefix = provider + "/";
  return { provider, model: model.startsWith(prefix) ? model.slice(prefix.length) : model };
}

export function agyQuotaPool(model: string): "Gemini Models" | "Claude and GPT models" | null {
  const family = modelForRate("agy", model)?.provider;
  if (family === "google") {
    return "Gemini Models";
  }
  return family ? "Claude and GPT models" : null;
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

export function bucketValue(row: ValuationCounters, rate: ModelRate): number | null {
  const { input_tokens: rawInput, output_tokens: output, cached_tokens: cached } = row;
  const input = inputIncludingCache(row.source, rawInput, cached);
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
    (row.source === "agy" || readRate !== rate.input_per_mtok) &&
    (cached === null || row.cached_counted !== row.unit_count)
  ) {
    return null;
  }
  const writes = row.cache_write_tokens;
  if (
    row.source !== "opencode" &&
    // AGY reports fresh input, cache reads and output. Estimate those observed fields.
    (row.source !== "agy" || writes !== null) &&
    writeRate !== rate.input_per_mtok &&
    (writes === null || row.cache_write_counted !== row.unit_count)
  ) {
    return null;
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
