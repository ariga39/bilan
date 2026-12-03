export type CoverageBasis = "columns" | "gaps";

/**
 * How the upstream source accounts for cached input tokens:
 * - "cache-included": reported input_tokens already includes cached_tokens.
 * - "cache-separate": reported input_tokens is uncached only; total input is
 *   input + cached, so cached_tokens must always be counted before valuing a
 *   bucket.
 */
export type TokenAccountingMode = "cache-included" | "cache-separate";

/**
 * Exact 3-way cache_write valuation policy:
 * - "required": when writeRate !== inputRate, cache_write_tokens must be non-null
 *   AND cache_write_counted === unit_count.
 * - "optional-null": NULL cache_write_tokens are priceable (and weekly SQL treats
 *   NULL rows as cache_write_counted = unit_count), but non-null partial coverage
 *   is still unpriced.
 * - "use-reported": skips the cache_write completeness check, then charges
 *   reported writes (null behaves as 0) while still enforcing read + write <= input.
 */
export type CacheWritePolicy = "required" | "optional-null" | "use-reported";

export type QuotaVisibilityPolicy =
  | { readonly kind: "always" }
  | { readonly kind: "active-window"; readonly maxAgeMs: number };

export interface RateModelLookup {
  provider: string;
  model: string;
}

export interface UsageIdentity {
  model: string;
  effort: string;
}

export interface SubscriptionPlugin<Id extends string = string> {
  readonly id: Id;
  /** URL route slug for /quotas/$source (e.g. "chatgpt", "google", "opencode"). */
  readonly slug: string;
  /** Quota card / route display name (e.g. "ChatGPT Subs", "Google AI Subs"). */
  readonly quotaLabel: string;
  /** Usage view display name (e.g. "Codex", "AGY", "OpenCode Go"). */
  readonly usageLabel: string;
  /** Anonymous public account prefix (e.g. "ChatGPT", "Google", "Go"). */
  readonly accountPrefix: string;

  readonly quota: {
    readonly visibility: QuotaVisibilityPolicy;
    /** Strip unverified upstream window.label before public projection. */
    readonly stripWindowLabel: boolean;
    /** Whether this source supports weekly USD-equivalent valuation. */
    readonly supportsWeeklyValue: boolean;
    /**
     * Maps a usage model name to its quota bucket_id pool when a source splits
     * weekly quota across multiple pools. Omitted for single-pool sources.
     * Returns null for unknown models, which stay unmapped and unpriced.
     */
    quotaPoolForModel?(model: string): string | null;
  };

  readonly usage: {
    readonly tokenAccounting: TokenAccountingMode;
    readonly cacheWritePolicy: CacheWritePolicy;
    readonly coverageBasis: CoverageBasis;
    /** True if usage_buckets carries per-account attribution for dashboard account numbering. */
    readonly hasPerAccountUsage: boolean;
    /** Placeholders excluded from per-account quota valuation. */
    readonly unattributedAccounts: ReadonlyArray<string>;
    /**
     * Legacy placeholders excluded from dashboard usage attribution and sorted
     * after numbered accounts. Only sources with historical unattributed rows set it.
     */
    readonly legacyUnattributedAccounts?: ReadonlyArray<string>;
    /** Pricing providers synced from models.dev for this source. */
    readonly rateProviders: ReadonlyArray<string>;
    /** Provider-specific usage model/effort normalization for reader projections. */
    normalizeUsage?(usage: UsageIdentity): UsageIdentity;
    /** Models excluded from both API-equivalent pricing and coverage. */
    isExcludedFromValuation(rawModel: string): boolean;
    /** Normalize raw model string to { provider, model } for rate lookup, or null if unsupported. */
    resolveRateModel(rawModel: string): RateModelLookup | null;
  };
}

export interface BalancePlugin<Id extends string = string> {
  readonly id: Id;
  readonly label: string;
  readonly producerId: string;
  readonly displayName: string;
  readonly expectedIntervalSeconds: number;
  /** True if upstream reports a monotonic cumulative_usage field. */
  readonly reportsCumulativeUsage: boolean;
}
