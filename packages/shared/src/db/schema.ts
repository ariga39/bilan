import { desc } from "drizzle-orm";
import {
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

export const producers = sqliteTable(
  "producers",
  {
    producerId: text("producer_id"),
    mode: text("mode").notNull(),
    displayName: text("display_name").notNull(),
    scopesJson: text("scopes_json").notNull(),
    expectedIntervalSeconds: integer("expected_interval_seconds").notNull().default(3600),
    lastBatchSeq: integer("last_batch_seq").notNull().default(0),
    lastHeartbeatAt: text("last_heartbeat_at"),
    lastAttemptAt: text("last_attempt_at"),
    lastStatus: text("last_status"),
    lastError: text("last_error"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.producerId] })],
);

export const balanceSnapshots = sqliteTable(
  "balance_snapshots",
  {
    producerId: text("producer_id").notNull(),
    provider: text("provider").notNull(),
    account: text("account").notNull().default("default"),
    currency: text("currency").notNull(),
    sampledAt: text("sampled_at").notNull(),
    totalBalance: real("total_balance"),
    toppedUpBalance: real("topped_up_balance"),
    grantedBalance: real("granted_balance"),
    cumulativeUsage: real("cumulative_usage"),
    creditLimit: real("credit_limit"),
    isAvailable: integer("is_available"),
    ingestedAt: text("ingested_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.producerId, t.provider, t.account, t.currency, t.sampledAt] }),
    index("idx_balance_latest").on(t.provider, t.account, t.currency, desc(t.sampledAt)),
    index("idx_balance_provider_time").on(t.provider, t.sampledAt),
  ],
);

export const usageBuckets = sqliteTable(
  "usage_buckets",
  {
    producerId: text("producer_id").notNull(),
    source: text("source").notNull(),
    account: text("account").notNull().default("default"),
    actorKind: text("actor_kind").notNull(),
    actorId: text("actor_id").notNull().default("unknown"),
    model: text("model").notNull().default("unknown"),
    effort: text("effort").notNull().default(""),
    bucketStart: text("bucket_start").notNull(),
    unitKind: text("unit_kind").notNull(),
    unitCount: integer("unit_count").notNull().default(0),
    coverageGaps: integer("coverage_gaps").notNull().default(0),
    inputTokens: integer("input_tokens"),
    inputCounted: integer("input_counted").notNull().default(0),
    cachedTokens: integer("cached_tokens"),
    cachedCounted: integer("cached_counted").notNull().default(0),
    uncachedTokens: integer("uncached_tokens"),
    uncachedCounted: integer("uncached_counted").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens"),
    cacheWriteCounted: integer("cache_write_counted").notNull().default(0),
    outputTokens: integer("output_tokens"),
    outputCounted: integer("output_counted").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens"),
    reasoningCounted: integer("reasoning_counted").notNull().default(0),
    accountingBasis: text("accounting_basis").notNull().default("unknown"),
    sourceVersion: text("source_version").notNull().default("unknown"),
    batchSeq: integer("batch_seq").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({
      columns: [
        t.producerId,
        t.source,
        t.account,
        t.actorKind,
        t.actorId,
        t.model,
        t.effort,
        t.bucketStart,
      ],
    }),
    index("idx_usage_buckets_time").on(t.bucketStart, t.source),
    index("idx_usage_buckets_source_time").on(t.source, t.bucketStart),
    index("idx_usage_buckets_source_account").on(t.source, t.account),
  ],
);

export const usageIntervalTotals = sqliteTable(
  "usage_interval_totals",
  {
    producerId: text("producer_id").notNull(),
    source: text("source").notNull(),
    account: text("account").notNull(),
    model: text("model").notNull(),
    unitKind: text("unit_kind").notNull(),
    accountingBasis: text("accounting_basis").notNull(),
    intervalStart: text("interval_start").notNull(),
    intervalEnd: text("interval_end").notNull(),
    bucketStart: text("bucket_start").notNull(),
    priceableFlag: integer("priceable_flag").notNull(),
    unitCount: integer("unit_count").notNull().default(0),
    coverageGaps: integer("coverage_gaps").notNull().default(0),
    inputTokens: integer("input_tokens"),
    inputCounted: integer("input_counted").notNull().default(0),
    cachedTokens: integer("cached_tokens"),
    cachedCounted: integer("cached_counted").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens"),
    cacheWriteCounted: integer("cache_write_counted").notNull().default(0),
    outputTokens: integer("output_tokens"),
    outputCounted: integer("output_counted").notNull().default(0),
    sourceVersion: text("source_version").notNull().default("unknown"),
    batchSeq: integer("batch_seq").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({
      columns: [
        t.producerId,
        t.source,
        t.account,
        t.model,
        t.unitKind,
        t.accountingBasis,
        t.intervalStart,
        t.intervalEnd,
        t.bucketStart,
        t.priceableFlag,
      ],
    }),
    index("idx_usage_interval_totals_lookup").on(
      t.source,
      t.account,
      t.intervalStart,
      t.intervalEnd,
      t.bucketStart,
    ),
  ],
);

export const quotaObservations = sqliteTable(
  "quota_observations",
  {
    producerId: text("producer_id").notNull(),
    sampleId: text("sample_id").notNull(),
    source: text("source").notNull(),
    account: text("account").notNull().default("default"),
    observerMachine: text("observer_machine").notNull().default("unknown"),
    sampledAt: text("sampled_at").notNull(),
    intervalSeconds: integer("interval_seconds"),
    status: text("status").notNull(),
    timeAnomaly: text("time_anomaly"),
    errorSummary: text("error_summary"),
    ingestedAt: text("ingested_at").notNull(),
    batchSeq: integer("batch_seq").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.producerId, t.sampleId] }),
    index("idx_quota_obs_latest").on(t.source, t.account, desc(t.sampledAt)),
    index("idx_quota_obs_source_status_time").on(t.source, t.status, t.sampledAt),
    index("idx_quota_obs_source_account").on(t.source, t.account),
  ],
);

export const quotaWindows = sqliteTable(
  "quota_windows",
  {
    producerId: text("producer_id").notNull(),
    sampleId: text("sample_id").notNull(),
    bucketId: text("bucket_id").notNull(),
    slot: text("slot").notNull(),
    label: text("label"),
    usedPercent: real("used_percent"),
    remainingPercent: real("remaining_percent"),
    status: text("status"),
    resetsAt: text("resets_at"),
    windowDurationMins: integer("window_duration_mins"),
    metaJson: text("meta_json"),
  },
  (t) => [
    primaryKey({ columns: [t.producerId, t.sampleId, t.bucketId, t.slot] }),
    foreignKey({
      columns: [t.producerId, t.sampleId],
      foreignColumns: [quotaObservations.producerId, quotaObservations.sampleId],
    }).onDelete("cascade"),
  ],
);

export const modelRates = sqliteTable(
  "model_rates",
  {
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    effectiveFrom: text("effective_from").notNull(),
    source: text("source").notNull(),
    inputPerMtok: real("input_per_mtok").notNull(),
    outputPerMtok: real("output_per_mtok").notNull(),
    cacheReadPerMtok: real("cache_read_per_mtok"),
    cacheWritePerMtok: real("cache_write_per_mtok"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.model, t.effectiveFrom, t.source] })],
);

export const modelRateAliases = sqliteTable(
  "model_rate_aliases",
  {
    provider: text("provider").notNull(),
    alias: text("alias").notNull(),
    canonicalModel: text("canonical_model").notNull(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.alias] })],
);
