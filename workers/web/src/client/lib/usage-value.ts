import type { UsageBreakdownRow } from "@bilan/shared";

export function estimateValue(
  rows: ReadonlyArray<Pick<UsageBreakdownRow, "unit_count" | "valuation">>,
) {
  let usd: number | null = null;
  let priced = 0;
  let requests = 0;
  const missing = new Set<string>();
  for (const row of rows) {
    requests += row.unit_count;
    if (!row.valuation) {
      continue;
    }
    if (row.valuation.usd !== null) {
      usd = (usd ?? 0) + row.valuation.usd;
    }
    priced += row.valuation.priced;
    for (const model of row.valuation.missing) {
      missing.add(model);
    }
  }
  return { usd, priced, requests, missing: [...missing].sort() };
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
