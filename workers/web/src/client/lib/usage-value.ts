import type { UsageBreakdownRow } from "@bilan/shared";

import { formatWholeUsd } from "./format";

export function estimateValue(
  rows: ReadonlyArray<Pick<UsageBreakdownRow, "unit_count" | "valuation">>,
) {
  let usd: number | null = null;
  let priced = 0;
  let requests = 0;
  let excluded = 0;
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
    excluded += row.valuation.excluded ?? 0;
    for (const model of row.valuation.missing) {
      missing.add(model);
    }
  }
  return { usd, priced, requests, excluded, missing: [...missing].sort() };
}

export function estimateLabel(
  value: Pick<ReturnType<typeof estimateValue>, "usd" | "priced" | "requests"> & {
    excluded?: number | undefined;
  },
): string {
  const amount = formatWholeUsd(value.usd);
  return value.usd !== null && value.priced < value.requests - (value.excluded ?? 0)
    ? amount + " subtotal"
    : amount;
}
