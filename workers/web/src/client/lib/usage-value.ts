import { inputIncludingCache } from "@bilan/shared";
import type { UsageBreakdownRow, UsageCounters } from "@bilan/shared";
import snapshot from "./api-rates.json";

interface Rates {
  input: number;
  output: number;
  cache_read?: number;
  cache_write?: number;
}
// Standard USD per million text tokens from https://models.dev/api.json on 2026-12-03.
// The retired gpt-5.1-codex rate comes from its official OpenAI model page.
const prices: Record<keyof typeof snapshot, Record<string, Rates>> = snapshot;
const flashNames = new Set([
  "deepseek-flash",
  "deepseek-v4-flash",
  "deepseek-v4-flash-vision-exp",
  "deepseek-v4.1-flash-1017",
]);

function ratesFor(row: ModelUsage): Rates | undefined {
  const provider =
    row.source === "agy"
      ? "google"
      : row.source === "codex"
        ? "openai"
        : row.source === "opencode"
          ? "opencode-go"
          : null;
  if (!provider) {
    return undefined;
  }
  let model = row.model.trim().toLowerCase();
  if (model.startsWith(provider + "/")) {
    model = model.slice(provider.length + 1);
  }
  if (provider === "opencode-go" && flashNames.has(model)) {
    model = "deepseek-v4.1-flash";
  }
  const rates = prices[provider];
  return Object.hasOwn(rates, model) ? rates[model] : undefined;
}

type ModelUsage = Pick<UsageBreakdownRow, "model" | "source"> & UsageCounters;
export function bucketValue(row: ModelUsage, rate = ratesFor(row)): number | null {
  if (!rate) {
    return null;
  }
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
  const readRate = rate.cache_read ?? rate.input;
  const writeRate = rate.cache_write ?? rate.input;
  if (readRate !== rate.input && (cached === null || row.cached_counted !== row.unit_count)) {
    return null;
  }
  const writes = row.cache_write_tokens;
  if (
    row.source !== "opencode" &&
    writeRate !== rate.input &&
    (writes === null || row.cache_write_counted !== row.unit_count)
  ) {
    return null;
  }
  const read = readRate === rate.input ? 0 : (cached ?? 0);
  const write = writeRate === rate.input ? 0 : (writes ?? 0);
  if (read + write > input) {
    return null;
  }
  return (
    ((input - read - write) * rate.input +
      read * readRate +
      write * writeRate +
      output * rate.output) /
    1_000_000
  );
}

export function estimateValue(rows: ReadonlyArray<UsageBreakdownRow>) {
  let total = 0;
  let priced = 0;
  let requests = 0;
  const missing = new Set<string>();
  for (const row of rows) {
    requests += row.unit_count;
    const rate = ratesFor(row);
    if (!rate) {
      missing.add(row.model || "unknown");
      continue;
    }
    if (row.valuation) {
      total += row.valuation.usd ?? 0;
      priced += row.valuation.priced;
      continue;
    }
    const value = bucketValue(row, rate);
    if (value === null) {
      continue;
    }
    total += value;
    priced += row.unit_count;
  }
  return { usd: priced ? total : null, priced, requests, missing: [...missing].sort() };
}

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
export function estimateLabel(
  value: Pick<ReturnType<typeof estimateValue>, "usd" | "priced" | "requests">,
): string {
  const amount =
    value.usd === null ? "NA" : value.usd > 0 && value.usd < 1 ? "<$1" : dollars.format(value.usd);
  return value.usd !== null && value.priced < value.requests ? amount + " subtotal" : amount;
}
