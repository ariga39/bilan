import { DELTA_WINDOW_DAYS } from "@bilan/shared";
import type {
  BalanceHistoryResponse,
  BalanceHistorySeries,
  BalanceView,
  BalanceWindowDelta,
  DeltaWindowDays,
} from "@bilan/shared";
import { balanceSnapshots } from "@bilan/shared/db";
import type { BilanDb } from "@bilan/shared/db";
import { and, asc, desc, eq, gte, isNotNull, lte, sql } from "drizzle-orm";

import { isBalanceProvider } from "../plugins";
import type { BalanceProvider } from "../plugins";
import { ageSeconds, DAY_MS, parseTimestamp } from "./time";

interface BaselineRow {
  sampled_at: string;
  total_balance: number | null;
  cumulative_usage: number | null;
}

export async function loadLatestBalances(database: BilanDb) {
  const ranked = database.$with("ranked_balances").as(
    database
      .select({
        producer_id: balanceSnapshots.producerId,
        provider: balanceSnapshots.provider,
        account: balanceSnapshots.account,
        currency: balanceSnapshots.currency,
        sampled_at: balanceSnapshots.sampledAt,
        ingested_at: balanceSnapshots.ingestedAt,
        total_balance: balanceSnapshots.totalBalance,
        topped_up_balance: balanceSnapshots.toppedUpBalance,
        granted_balance: balanceSnapshots.grantedBalance,
        cumulative_usage: balanceSnapshots.cumulativeUsage,
        credit_limit: balanceSnapshots.creditLimit,
        is_available: balanceSnapshots.isAvailable,
        row_number: sql<number>`ROW_NUMBER() OVER (
          PARTITION BY ${balanceSnapshots.provider}, ${balanceSnapshots.account}, ${balanceSnapshots.currency}
          ORDER BY ${balanceSnapshots.sampledAt} DESC, ${balanceSnapshots.ingestedAt} DESC,
                   ${balanceSnapshots}.rowid DESC
        )`.as("row_number"),
      })
      .from(balanceSnapshots),
  );

  return database
    .with(ranked)
    .select({
      producer_id: ranked.producer_id,
      provider: ranked.provider,
      account: ranked.account,
      currency: ranked.currency,
      sampled_at: ranked.sampled_at,
      ingested_at: ranked.ingested_at,
      total_balance: ranked.total_balance,
      topped_up_balance: ranked.topped_up_balance,
      granted_balance: ranked.granted_balance,
      cumulative_usage: ranked.cumulative_usage,
      credit_limit: ranked.credit_limit,
      is_available: ranked.is_available,
    })
    .from(ranked)
    .where(eq(ranked.row_number, 1))
    .orderBy(asc(ranked.provider), asc(ranked.currency), asc(ranked.account));
}

type LatestBalanceRow = Awaited<ReturnType<typeof loadLatestBalances>>[number];

async function loadBaseline(
  database: BilanDb,
  balance: LatestBalanceRow,
  windowDays: DeltaWindowDays,
  nowMs: number,
): Promise<BaselineRow | null> {
  const cutoff = new Date(nowMs - windowDays * DAY_MS).toISOString();
  const rows = await database
    .select({
      sampled_at: balanceSnapshots.sampledAt,
      total_balance: balanceSnapshots.totalBalance,
      cumulative_usage: balanceSnapshots.cumulativeUsage,
    })
    .from(balanceSnapshots)
    .where(
      and(
        eq(balanceSnapshots.provider, balance.provider),
        eq(balanceSnapshots.account, balance.account),
        eq(balanceSnapshots.currency, balance.currency),
        lte(balanceSnapshots.sampledAt, balance.sampled_at),
        lte(balanceSnapshots.sampledAt, cutoff),
        sql<boolean>`${balanceSnapshots.sampledAt} < ${balance.sampled_at}`,
      ),
    )
    .orderBy(
      desc(balanceSnapshots.sampledAt),
      desc(balanceSnapshots.ingestedAt),
      desc(sql<number>`${balanceSnapshots}.rowid`),
    )
    .limit(1);
  return rows[0] ?? null;
}

async function hasCumulativeUsageDecrease(
  database: BilanDb,
  balance: LatestBalanceRow,
  baseline: BaselineRow,
): Promise<boolean> {
  // A reset inside the window can still leave latest - baseline positive.
  const rows = await database
    .select({ cumulative_usage: balanceSnapshots.cumulativeUsage })
    .from(balanceSnapshots)
    .where(
      and(
        eq(balanceSnapshots.provider, balance.provider),
        eq(balanceSnapshots.account, balance.account),
        eq(balanceSnapshots.currency, balance.currency),
        gte(balanceSnapshots.sampledAt, baseline.sampled_at),
        lte(balanceSnapshots.sampledAt, balance.sampled_at),
        isNotNull(balanceSnapshots.cumulativeUsage),
      ),
    )
    .orderBy(
      asc(balanceSnapshots.sampledAt),
      asc(balanceSnapshots.ingestedAt),
      asc(sql<number>`${balanceSnapshots}.rowid`),
    );

  let previous: number | null = null;
  for (const row of rows) {
    if (row.cumulative_usage === null) {
      continue;
    }
    if (previous !== null && row.cumulative_usage < previous) {
      return true;
    }
    previous = row.cumulative_usage;
  }

  return false;
}

async function loadDelta(
  database: BilanDb,
  balance: LatestBalanceRow,
  windowDays: DeltaWindowDays,
  nowMs: number,
  expectedIntervalSeconds: number,
): Promise<BalanceWindowDelta> {
  const baseline = await loadBaseline(database, balance, windowDays, nowMs);
  const windowMs = windowDays * DAY_MS;
  const cutoffMs = nowMs - windowMs;
  const toleranceMs = Math.max(1, expectedIntervalSeconds) * 2 * 1000;
  const currentMs = parseTimestamp(balance.sampled_at);
  const baselineMs = baseline === null ? null : parseTimestamp(baseline.sampled_at);

  const actualIntervalSeconds =
    currentMs !== null && baselineMs !== null
      ? Math.max(0, Math.round((currentMs - baselineMs) / 1000))
      : null;

  const netDelta =
    baseline !== null && balance.total_balance !== null && baseline.total_balance !== null
      ? balance.total_balance - baseline.total_balance
      : null;

  const reportedUsageDelta =
    baseline !== null && balance.cumulative_usage !== null && baseline.cumulative_usage !== null
      ? balance.cumulative_usage - baseline.cumulative_usage
      : null;
  const reportedUsageDiscontinuity =
    baseline !== null ? await hasCumulativeUsageDecrease(database, balance, baseline) : false;

  let coverage: BalanceWindowDelta["coverage"] = "full";
  let coverageReason: BalanceWindowDelta["coverage_reason"] = null;

  if (baseline === null) {
    coverage = "unavailable";
    coverageReason = "missing_baseline";
  } else if (netDelta === null) {
    coverage = "unavailable";
    coverageReason = "missing_value";
  } else if (currentMs === null || Math.abs(nowMs - currentMs) > toleranceMs) {
    coverage = "partial";
    coverageReason = "stale_current_sample";
  } else if (baselineMs === null || Math.abs(cutoffMs - baselineMs) > toleranceMs) {
    coverage = "partial";
    coverageReason = "boundary_mismatch";
  }

  return {
    window_days: windowDays,
    net_delta: netDelta,
    reported_usage_delta: reportedUsageDelta,
    reported_usage_delta_discontinuity: reportedUsageDiscontinuity,
    baseline_sampled_at: baseline?.sampled_at ?? null,
    actual_interval_seconds: actualIntervalSeconds,
    coverage,
    coverage_reason: coverageReason,
    history_complete: coverage === "full",
  };
}

export async function getBalanceViews(
  database: BilanDb,
  latestBalances: ReadonlyArray<LatestBalanceRow>,
  expectedIntervals: ReadonlyMap<string, number>,
  now: Date,
): Promise<Array<BalanceView>> {
  const nowMs = now.getTime();
  const balances = await Promise.all(
    latestBalances.map(async (row): Promise<BalanceView | null> => {
      if (!isBalanceProvider(row.provider)) {
        return null;
      }

      const dataAge = ageSeconds(nowMs, row.sampled_at);
      const expectedInterval = expectedIntervals.get(row.producer_id) ?? 1800;
      const deltas = await Promise.all(
        DELTA_WINDOW_DAYS.map((windowDays) =>
          loadDelta(database, row, windowDays, nowMs, expectedInterval),
        ),
      );

      return {
        producer_id: row.producer_id,
        provider: row.provider,
        account: row.account,
        currency: row.currency,
        sampled_at: row.sampled_at,
        ingested_at: row.ingested_at,
        total_balance: row.total_balance,
        topped_up_balance: row.topped_up_balance,
        granted_balance: row.granted_balance,
        cumulative_usage: row.cumulative_usage,
        credit_limit: row.credit_limit,
        is_available: row.is_available === null ? null : row.is_available === 1,
        data_age_seconds: dataAge,
        is_stale: dataAge === null || dataAge > expectedInterval * 2,
        deltas,
      };
    }),
  );
  return balances.filter((balance): balance is BalanceView => balance !== null);
}

export async function getBalanceHistory(
  database: BilanDb,
  provider: BalanceProvider,
  days: number,
  now: Date = new Date(),
): Promise<BalanceHistoryResponse> {
  const cutoff = new Date(now.getTime() - days * DAY_MS).toISOString();
  const rows = await database
    .select({
      account: balanceSnapshots.account,
      currency: balanceSnapshots.currency,
      sampled_at: balanceSnapshots.sampledAt,
      ingested_at: balanceSnapshots.ingestedAt,
      total_balance: balanceSnapshots.totalBalance,
      cumulative_usage: balanceSnapshots.cumulativeUsage,
    })
    .from(balanceSnapshots)
    .where(and(eq(balanceSnapshots.provider, provider), gte(balanceSnapshots.sampledAt, cutoff)))
    .orderBy(
      asc(balanceSnapshots.sampledAt),
      asc(balanceSnapshots.ingestedAt),
      asc(sql<number>`${balanceSnapshots}.rowid`),
    );

  const seriesByKey = new Map<string, BalanceHistorySeries>();
  for (const row of rows) {
    const key = `${row.account}\u0000${row.currency}`;
    let series = seriesByKey.get(key);
    if (!series) {
      series = { account: row.account, currency: row.currency, points: [] };
      seriesByKey.set(key, series);
    }
    series.points.push({
      sampled_at: row.sampled_at,
      ingested_at: row.ingested_at,
      total_balance: row.total_balance,
      cumulative_usage: row.cumulative_usage,
    });
  }

  const series = [...seriesByKey.values()].sort(
    (left, right) =>
      left.currency.localeCompare(right.currency) || left.account.localeCompare(right.account),
  );

  return { provider, days, series };
}
