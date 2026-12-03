import { subscriptionPlugin } from "@bilan/shared";
import { usageBuckets as usage } from "@bilan/shared/db";
import type { BilanDb } from "@bilan/shared/db";
import { HOUR_MS } from "@bilan/shared";
import type { WeeklyQuotaSource } from "@bilan/shared";
import { and, asc, eq, gt, gte, lt, notInArray, sql } from "drizzle-orm";

export function weeklyUsage(database: BilanDb, source: WeeklyQuotaSource, start: Date, now: Date) {
  const plugin = subscriptionPlugin(source);
  const cacheSeparate = plugin?.usage.tokenAccounting === "cache-separate";
  const optionalNullWrite = plugin?.usage.cacheWritePolicy === "optional-null";
  const completeRead = sql<boolean>`${usage.cachedTokens} IS NOT NULL AND ${usage.cachedCounted} = ${usage.unitCount}`;
  const completeWrite = sql<boolean>`${usage.cacheWriteTokens} IS NOT NULL AND ${usage.cacheWriteCounted} = ${usage.unitCount}`;
  const read = sql<number>`coalesce(${usage.cachedTokens}, 0)`;
  const write = sql<number>`coalesce(${usage.cacheWriteTokens}, 0)`;
  const input = cacheSeparate ? sql<number>`${usage.inputTokens} + ${read}` : usage.inputTokens;
  const canWrite = optionalNullWrite
    ? sql<boolean>`(${usage.cacheWriteTokens} IS NULL OR (${completeWrite}))`
    : completeWrite;
  const priceable = sql<number>`CASE WHEN
    ${usage.inputTokens} IS NOT NULL AND ${usage.inputCounted} = ${usage.unitCount}
    AND ${usage.outputTokens} IS NOT NULL AND ${usage.outputCounted} = ${usage.unitCount}
    AND (${!cacheSeparate} OR (${completeRead}))
    THEN 1
      + CASE WHEN (${completeRead}) AND ${read} <= ${input} THEN 2 ELSE 0 END
      + CASE WHEN (${canWrite}) AND ${write} <= ${input} THEN 4 ELSE 0 END
      + CASE WHEN (${completeRead}) AND (${canWrite}) AND ${read} + ${write} <= ${input} THEN 8 ELSE 0 END
    ELSE 0 END`;
  const unattributed = plugin?.usage.unattributedAccounts ?? [];
  // The bits preserve the per-row requirements of all four possible cache rate
  // combinations. SUM can then aggregate compatible rows without letting
  // missing data in one actor's row change the valuation of another actor.
  return database
    .select({
      source: usage.source,
      account: usage.account,
      model: usage.model,
      bucket_start: usage.bucketStart,
      unit_kind: usage.unitKind,
      unit_count: sql<number>`sum(${usage.unitCount})`,
      priceable_flag: priceable,
      input_tokens: sql<number | null>`sum(${usage.inputTokens})`,
      input_counted: sql<number>`sum(${usage.inputCounted})`,
      cached_tokens: sql<number | null>`sum(${usage.cachedTokens})`,
      cached_counted: sql<number>`sum(${usage.cachedCounted})`,
      cache_write_tokens: sql<number | null>`sum(${usage.cacheWriteTokens})`,
      cache_write_counted: sql<number>`sum(CASE WHEN ${optionalNullWrite} AND ${usage.cacheWriteTokens} IS NULL
      THEN ${usage.unitCount} ELSE ${usage.cacheWriteCounted} END)`,
      output_tokens: sql<number | null>`sum(${usage.outputTokens})`,
      output_counted: sql<number>`sum(${usage.outputCounted})`,
    })
    .from(usage)
    .where(
      and(
        eq(usage.source, source),
        unattributed.length === 0 ? undefined : notInArray(usage.account, [...unattributed]),
        gte(
          usage.bucketStart,
          new Date(Math.floor(start.getTime() / HOUR_MS) * HOUR_MS).toISOString(),
        ),
        lt(usage.bucketStart, now.toISOString()),
        gt(usage.unitCount, 0),
      ),
    )
    .groupBy(
      usage.source,
      usage.account,
      usage.model,
      usage.bucketStart,
      usage.accountingBasis,
      usage.unitKind,
      priceable,
    )
    .orderBy(asc(usage.bucketStart));
}
