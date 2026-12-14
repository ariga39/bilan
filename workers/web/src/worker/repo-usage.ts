import { HOUR_MS, utcSecondIso } from "@bilan/shared";
import {
  repoUsageBuckets as b,
  usageBuckets as g,
  githubExcludedRepos,
  githubRepositories as r,
  githubInstallations as i,
  githubConfiguredOwners as c,
} from "@bilan/shared/db";
import type { BilanDb } from "@bilan/shared/db";
import { and, gt, gte, lt, lte, max, eq, sql, isNull, or } from "drizzle-orm";
import { loadRateBook } from "./rates";
import type { ValueBucket } from "./rates";

export const visibleRepository = and(
  eq(r.isAccessible, 1),
  eq(r.isExcluded, 0),
  eq(i.status, "active"),
  eq(i.ownerLogin, r.owner),
  eq(i.ownerType, c.ownerType),
  or(isNull(c.expectedInstallId), eq(c.expectedInstallId, i.installationId)),
);
const columns = {
  source: b.source,
  accounting_basis: b.accountingBasis,
  unit_kind: b.unitKind,
  model: b.model,
  bucket_start: b.bucketStart,
  repoKey: b.repoKey,
  repoMatchKind: b.repoMatchKind,
  unit_count: b.unitCount,
  coverage_gaps: b.coverageGaps,
  input_tokens: b.inputTokens,
  input_counted: b.inputCounted,
  cached_tokens: b.cachedTokens,
  cached_counted: b.cachedCounted,
  output_tokens: b.outputTokens,
  output_counted: b.outputCounted,
  cache_write_tokens: b.cacheWriteTokens,
  cache_write_counted: b.cacheWriteCounted,
  uncached_counted: b.uncachedCounted,
  reasoning_counted: b.reasoningCounted,
};
type Bucket = Parameters<ValueBucket>[0] & {
  accounting_basis: string;
  unit_kind: string;
  coverage_gaps: number;
  uncached_counted: number;
  reasoning_counted: number;
};
function basis(row: Bucket) {
  const { source, accounting_basis, unit_kind } = row;
  return { source, accounting_basis, unit_kind };
}
function basisKey(row: Bucket) {
  return [row.source, row.accounting_basis, row.unit_kind].join("/");
}
function valuation(priced: boolean, incomplete: boolean, usd: number) {
  const valuation_status = !incomplete ? "complete" : priced ? "partial" : "unavailable";
  return {
    estimated_usd: valuation_status === "unavailable" ? null : usd,
    valuation_status,
  } as const;
}
function rollup(parts: Array<ReturnType<typeof summarize>>) {
  return valuation(
    parts.some((p) => p.priced_units > 0),
    parts.some((p) => p.priced_units < p.eligible_units),
    parts.reduce((total, p) => (p.estimated_usd === null ? total : total + p.estimated_usd), 0),
  );
}
type TokenTotals = Pick<Bucket, "input_tokens" | "cached_tokens" | "output_tokens">;
function summarize(rows: [Bucket, ...Array<Bucket>], value: ValueBucket, missing: Set<string>) {
  let unit_count = 0,
    priced_units = 0,
    eligible_units = 0,
    coverage_gaps = 0,
    cacheWriteCounted = 0,
    uncachedCounted = 0,
    reasoningCounted = 0,
    usd = 0;
  const models = new Map<string, number>();
  const tokens: TokenTotals = { input_tokens: null, cached_tokens: null, output_tokens: null };
  let partial = false;
  for (const row of rows) {
    unit_count += row.unit_count;
    coverage_gaps += row.coverage_gaps;
    models.set(row.model, (models.get(row.model) ?? 0) + row.unit_count);
    cacheWriteCounted += row.cache_write_counted;
    uncachedCounted += row.uncached_counted;
    reasoningCounted += row.reasoning_counted;
    for (const name of ["input", "cached", "output"] as const) {
      const field = `${name}_tokens` as const;
      const count = row[`${name}_counted`];
      if (count < row.unit_count || row[field] === null) {
        partial = true;
      }
      if (count > 0 && row[field] !== null) {
        tokens[field] = tokens[field] === null ? row[field] : tokens[field] + row[field];
      }
    }
    const price = value(row);
    if (price.missing) {
      missing.add(row.model);
    }
    if (!price.excluded) {
      eligible_units += row.unit_count;
      if (price.usd !== null) {
        priced_units += row.unit_count;
        usd += price.usd;
      }
    }
  }
  return {
    ...basis(rows[0]),
    unit_count,
    priced_units,
    eligible_units,
    coverage_gaps,
    ...tokens,
    is_partial:
      partial ||
      coverage_gaps > 0 ||
      [cacheWriteCounted, uncachedCounted, reasoningCounted].some(
        (count) => count > 0 && count < unit_count,
      ),
    ...valuation(priced_units > 0, priced_units < eligible_units, usd),
    top_models: [...models]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 3)
      .map(([model]) => model),
  };
}
function usage(rows: Array<Bucket>, value: ValueBucket) {
  const missing = new Set<string>();
  const by_source = Array.from(groups(rows, basisKey), (part) => summarize(part, value, missing));
  return { ...rollup(by_source), missing_models: [...missing], by_source };
}
function groups<T>(rows: Array<T>, key: (row: T) => string) {
  const map = new Map<string, [T, ...Array<T>]>();
  for (const row of rows) {
    const id = key(row);
    const list = map.get(id);
    if (list) {
      list.push(row);
    } else {
      map.set(id, [row]);
    }
  }
  return map.values();
}
function percent(n: number | null, d: number | null) {
  return n !== null && d !== null && d > 0 ? (n / d) * 100 : null;
}
function completeInputs(rows: Array<Bucket>) {
  return rows.reduce<number | null>(
    (sum, row) =>
      sum === null || row.input_tokens === null || row.input_counted !== row.unit_count
        ? null
        : sum + row.input_tokens,
    0,
  );
}
function maskSegment(segment: string) {
  const chars = Array.from(segment);
  if (chars.length < 2) {
    return "…";
  }
  return chars.length === 2 ? `${chars[0]}…` : `${chars[0]}…${chars.at(-1)}`;
}
function maskGithubRepo(repoKey: string, configuredOwners: Set<string>) {
  const [owner = "", name = ""] = repoKey.split("/");
  return `${configuredOwners.has(owner) ? owner : maskSegment(owner)}/${maskSegment(name)}`;
}
function isNamed(row: { repoMatchKind: string }) {
  return (
    row.repoMatchKind === "remote" ||
    row.repoMatchKind === "alias" ||
    row.repoMatchKind === "masked"
  );
}
async function reconcile(
  db: BilanDb,
  rows: Array<Bucket & { repoMatchKind: string }>,
  start: string,
  end: string,
) {
  const [gateway] = rows.some((row) => row.source === "codex")
    ? await db
        .select({
          units: sql<number | null>`sum(${g.unitCount})`,
          inputs: sql<
            number | null
          >`case when sum(${g.inputCounted})=sum(${g.unitCount}) and count(${g.inputTokens})=count(*) then sum(${g.inputTokens}) end`,
        })
        .from(g)
        .where(
          and(
            eq(g.source, "codex"),
            eq(g.accountingBasis, "debitmetre-audit-v1"),
            eq(g.unitKind, "request"),
            gt(g.unitCount, 0),
            gte(g.bucketStart, start),
            lt(g.bucketStart, end),
          ),
        )
    : [];
  return Array.from(groups(rows, basisKey), (list) => {
    const tuple = basis(list[0]);
    const named = list.filter(isNamed);
    const named_units = named.reduce((sum, row) => sum + row.unit_count, 0);
    const total_local_units = list.reduce((sum, row) => sum + row.unit_count, 0);
    const named_input_tokens = completeInputs(named);
    const total_local_input_tokens = completeInputs(list);
    const codex = tuple.source === "codex";
    const gateway_units = codex ? (gateway?.units ?? null) : null;
    const gateway_input_tokens = codex ? (gateway?.inputs ?? null) : null;
    return {
      ...tuple,
      local_attribution_share: {
        named_units,
        total_local_units,
        named_input_tokens,
        total_local_input_tokens,
        unit_share_pct: percent(named_units, total_local_units),
        token_share_pct: percent(named_input_tokens, total_local_input_tokens),
      },
      client_vs_gateway_fleet_comparison: {
        gateway_units,
        gateway_input_tokens,
        unit_ratio_pct: percent(total_local_units, gateway_units),
        token_ratio_pct: percent(total_local_input_tokens, gateway_input_tokens),
        status: gateway_units ? "ok" : "unavailable",
        scope_note: codex
          ? `Fleet-wide comparison of ${tuple.accounting_basis} and debitmetre-audit-v1. Coverage can differ, so subtraction is invalid.`
          : "No matching gateway for this source.",
      },
    };
  }).sort((a, b) => a.source.localeCompare(b.source));
}
export async function readRepoUsage(
  db: BilanDb,
  start: string,
  end: string,
  now: Date,
  configuredOwners: Set<string> | undefined,
  repo?: string,
) {
  const nonempty = gt(b.unitCount, 0);
  const freshnessLimit = utcSecondIso(new Date(now.getTime() + HOUR_MS));
  const [fresh] = await db
    .select({ latest: max(b.bucketStart) })
    .from(b)
    .where(and(nonempty, lte(b.bucketStart, freshnessLimit)));
  const rows = await db
    .select(columns)
    .from(b)
    .where(and(nonempty, gte(b.bucketStart, start), lt(b.bucketStart, end)));
  const named = new Map<string, ReturnType<typeof usage>>();
  const latest = fresh?.latest ?? null;
  if (!rows.length) {
    return { named, latest, attributed: null, reconciliation: [], unattributed_usage: [] };
  }
  const repositories = configuredOwners
    ? await db
        .select({ key: r.repoKey, visible: sql<number>`${visibleRepository}` })
        .from(r)
        .leftJoin(i, eq(i.installationId, r.installationId))
        .leftJoin(c, eq(c.ownerLogin, i.ownerLogin))
    : await db
        .select({ key: r.repoKey, visible: sql<number>`0` })
        .from(r)
        .where(eq(r.isPrivate, 1));
  const visibleKeys = new Set<string>();
  const tombstones = await db
    .selectDistinct({ key: githubExcludedRepos.repoKey })
    .from(githubExcludedRepos);
  const excludedKeys = new Set(tombstones.map(({ key }) => key));
  for (const { key, visible } of repositories) {
    (visible ? visibleKeys : excludedKeys).add(key);
  }
  for (const row of rows) {
    if (
      row.repoMatchKind !== "remote" ||
      row.repoKey.split("/").length !== 2 ||
      visibleKeys.has(row.repoKey)
    ) {
      continue;
    }
    if (excludedKeys.has(row.repoKey)) {
      row.repoKey = "__excluded__";
      row.repoMatchKind = "excluded";
    } else if (configuredOwners) {
      row.repoKey = "masked:" + maskGithubRepo(row.repoKey, configuredOwners);
      row.repoMatchKind = "masked";
    }
  }
  rows.sort(
    (a, b) =>
      a.repoKey.localeCompare(b.repoKey) ||
      a.source.localeCompare(b.source) ||
      a.model.localeCompare(b.model),
  );
  const value = await loadRateBook(db);
  const unattributed_usage = [];
  for (const list of groups(rows, (r) => r.repoKey)) {
    const first = list[0];
    const summary = usage(list, value);
    if (isNamed(first)) {
      named.set(first.repoKey, summary);
    } else {
      for (const source of summary.by_source) {
        unattributed_usage.push({
          ...source,
          repo_key: first.repoKey,
          repo_match_kind: first.repoMatchKind,
        });
      }
    }
  }
  const parts = [...named].flatMap(([key, item]) =>
    !repo || key === repo.toLowerCase() ? item.by_source : [],
  );
  const attributed = parts.length ? rollup(parts) : null;
  return {
    named,
    reconciliation: await reconcile(db, rows, start, end),
    attributed,
    unattributed_usage,
    latest,
  };
}
