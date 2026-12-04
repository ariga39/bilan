import { isQuotaSubjectVisible } from "@bilan/shared";
import type { QuotaObservation, QuotaSubject } from "@bilan/shared";
import { quotaResponseSchema, usageRangeResponseSchema } from "@bilan/shared/schemas";
import { bucketValue } from "@bilan/shared/valuation";
import type { ValuationCounters } from "@bilan/shared/valuation";
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";

import {
  BALANCE_PLUGINS,
  SUBSCRIPTION_PLUGINS,
  WEEKLY_VALUE_SOURCES,
  isQuotaSource,
  isWeeklyQuotaSource,
  subscriptionPlugin,
} from "../../src/plugins";
import type { WeeklyQuotaSource } from "../../src/plugins";
import { overviewResponseSchema } from "../../src/schemas";
import { app } from "../../src/worker/app";
import { clearDatabase, seedUsageBucket } from "./seed";

const HOUR_MS = 3_600_000;
const base = Math.floor(Date.now() / HOUR_MS) * HOUR_MS - 10 * HOUR_MS;
const at = (hours: number) => new Date(base + hours * HOUR_MS).toISOString();

function counters(source: string, overrides: Partial<ValuationCounters> = {}): ValuationCounters {
  return {
    source,
    unit_count: 1,
    input_tokens: 1000,
    input_counted: 1,
    cached_tokens: 0,
    cached_counted: 1,
    cache_write_tokens: null,
    cache_write_counted: 0,
    output_tokens: 0,
    output_counted: 1,
    ...overrides,
  };
}

const distinctCacheRate = {
  input_per_mtok: 1,
  output_per_mtok: 0,
  cache_read_per_mtok: 0.5,
  cache_write_per_mtok: 2,
};

function observation(source: string, sampledAt: string): QuotaObservation {
  return {
    sample_id: `sample-${source}-${sampledAt}`,
    observer_machine: "machine-a",
    sampled_at: sampledAt,
    interval_seconds: 300,
    sample_age_seconds: 0,
    is_stale: false,
    status: "ok",
    time_anomaly: null,
    error_summary: null,
    windows: [],
  };
}

function subject(source: string, sampledAt: string): QuotaSubject {
  return {
    source,
    account: "key-fp-1",
    latest_valid: observation(source, sampledAt),
    latest_attempt: null,
    anomalies: [],
  };
}

async function seedWeeklyCacheUsage(input: {
  source: "codex" | "agy";
  provider: string;
  model: string;
  bucketId: string;
  cacheWriteTokens: number | null;
  cacheWriteCounted: number;
}) {
  const account = "acct-sample-1";
  const producerId = "fixture";
  for (const [hour, used] of [
    [0, 0],
    [2, 20],
  ] as const) {
    const sampleId = `${input.source}-${hour}`;
    await env.DB.prepare(
      `INSERT INTO quota_observations
        (producer_id, sample_id, source, account, sampled_at, status, ingested_at)
        VALUES (?, ?, ?, ?, ?, 'ok', ?)`,
    )
      .bind(producerId, sampleId, input.source, account, at(hour), at(hour))
      .run();
    await env.DB.prepare(
      `INSERT INTO quota_windows
        (producer_id, sample_id, bucket_id, slot, window_duration_mins, used_percent)
        VALUES (?, ?, ?, 'weekly', 10080, ?)`,
    )
      .bind(producerId, sampleId, input.bucketId, used)
      .run();
  }
  await env.DB.prepare(
    `INSERT INTO usage_buckets
      (producer_id, source, account, actor_kind, actor_id, model, bucket_start, unit_kind,
       unit_count, input_tokens, input_counted, cached_tokens, cached_counted,
       cache_write_tokens, cache_write_counted, output_tokens, output_counted,
       accounting_basis, updated_at)
      VALUES (?, ?, ?, 'machine', 'machine-a', ?, ?, 'request',
       1, 1000, 1, 100, 1, ?, ?, 0, 1, 'fixture-v1', ?)`,
  )
    .bind(
      producerId,
      input.source,
      account,
      input.model,
      at(1),
      input.cacheWriteTokens,
      input.cacheWriteCounted,
      at(1),
    )
    .run();
  await env.DB.prepare(
    `INSERT INTO model_rates
      (provider, model, effective_from, source, input_per_mtok, output_per_mtok,
       cache_read_per_mtok, cache_write_per_mtok, updated_at)
      VALUES (?, ?, ?, 'manual', 1, 0, 0.5, 2, ?)`,
  )
    .bind(input.provider, input.model, at(0), at(0))
    .run();
}

describe("provider plugin registries", () => {
  it("keeps subscription identities, slugs, account prefixes, and rate providers unique", () => {
    expect(new Set(SUBSCRIPTION_PLUGINS.map((plugin) => plugin.id)).size).toBe(
      SUBSCRIPTION_PLUGINS.length,
    );
    expect(new Set(SUBSCRIPTION_PLUGINS.map((plugin) => plugin.slug)).size).toBe(
      SUBSCRIPTION_PLUGINS.length,
    );
    expect(new Set(SUBSCRIPTION_PLUGINS.map((plugin) => plugin.accountPrefix)).size).toBe(
      SUBSCRIPTION_PLUGINS.length,
    );

    for (const plugin of SUBSCRIPTION_PLUGINS) {
      expect(plugin.quotaLabel.length).toBeGreaterThan(0);
      expect(plugin.usageLabel.length).toBeGreaterThan(0);
      expect(isQuotaSource(plugin.id)).toBe(true);
      if (plugin.quota.supportsWeeklyValue) {
        expect(plugin.usage.rateProviders.length).toBeGreaterThan(0);
        expect(isWeeklyQuotaSource(plugin.id)).toBe(true);
      }
    }
    expect(WEEKLY_VALUE_SOURCES).toEqual(["codex", "agy"]);
  });

  it("types weekly quota sources as codex and agy only", () => {
    const sources: ReadonlyArray<WeeklyQuotaSource> = ["codex", "agy"];
    // @ts-expect-error OpenCode has no weekly-value route.
    const opencode: WeeklyQuotaSource = "opencode";
    expect(sources).toEqual(["codex", "agy"]);
    expect(opencode).toBe("opencode");
  });

  it("keeps balance providers backed by one unique producer identity each", () => {
    expect(new Set(BALANCE_PLUGINS.map((plugin) => plugin.id)).size).toBe(BALANCE_PLUGINS.length);
    expect(new Set(BALANCE_PLUGINS.map((plugin) => plugin.producerId)).size).toBe(
      BALANCE_PLUGINS.length,
    );
    for (const plugin of BALANCE_PLUGINS) {
      expect(plugin.expectedIntervalSeconds).toBeGreaterThan(0);
      expect(plugin.label.length).toBeGreaterThan(0);
      expect(plugin.displayName.length).toBeGreaterThan(0);
    }
  });

  it("maps AGY models to their quota pools and leaves unknown models unmapped", () => {
    const agy = subscriptionPlugin("agy");
    const poolForModel = agy?.quota.quotaPoolForModel;
    expect(poolForModel).toBeDefined();
    expect(poolForModel?.("gemini-3-pro-high")).toBe("Gemini Models");
    expect(poolForModel?.("anthropic/claude-sonnet-4-5")).toBe("Claude and GPT models");
    expect(poolForModel?.("unknown-fixture")).toBeNull();
    expect(subscriptionPlugin("codex")?.quota.quotaPoolForModel).toBeUndefined();
    expect(subscriptionPlugin("opencode")?.quota.quotaPoolForModel).toBeUndefined();
  });

  it("normalizes legacy Gemini usage through the AGY plugin with explicit effort precedence", () => {
    const normalize = subscriptionPlugin("agy")?.usage.normalizeUsage;
    expect(normalize).toBeDefined();
    expect(normalize?.({ model: "Google/Gemini-4-Neon-High", effort: "" })).toEqual({
      model: "gemini-4-neon",
      effort: "high",
    });
    expect(normalize?.({ model: "gemini-4-neon-low", effort: "medium" })).toEqual({
      model: "gemini-4-neon",
      effort: "medium",
    });
    expect(normalize?.({ model: "anthropic/claude-test", effort: "" })).toEqual({
      model: "anthropic/claude-test",
      effort: "",
    });
  });

  it("excludes Codex auto-review from both API-equivalent price and coverage", () => {
    const codex = SUBSCRIPTION_PLUGINS.find((plugin) => plugin.id === "codex");
    expect(codex?.usage.isExcludedFromValuation("codex-auto-review")).toBe(true);
    expect(codex?.usage.isExcludedFromValuation(" OpenAI/Codex-Auto-Review ")).toBe(true);
    expect(codex?.usage.isExcludedFromValuation("gpt-5.1-codex")).toBe(false);
  });
});

describe("cache_write valuation policies", () => {
  it("requires complete Codex cache_write counters when the write rate differs", () => {
    expect(
      bucketValue(counters("codex"), distinctCacheRate, subscriptionPlugin("codex")),
    ).toBeNull();
    expect(
      bucketValue(
        counters("codex", { cache_write_tokens: 100, cache_write_counted: 0 }),
        distinctCacheRate,
        subscriptionPlugin("codex"),
      ),
    ).toBeNull();
    expect(
      bucketValue(
        counters("codex", { cache_write_tokens: 100, cache_write_counted: 1 }),
        distinctCacheRate,
        subscriptionPlugin("codex"),
      ),
    ).toBeCloseTo(0.0011, 10);
  });

  it("prices null AGY cache_write but rejects partial non-null coverage", () => {
    const agy = counters("agy", {
      input_tokens: 1000,
      cached_tokens: 500,
      cache_write_tokens: null,
      cache_write_counted: 0,
    });
    expect(bucketValue(agy, distinctCacheRate, subscriptionPlugin("agy"))).toBeCloseTo(0.00125, 10);
    expect(
      bucketValue(
        { ...agy, cache_write_tokens: 100, cache_write_counted: 0 },
        distinctCacheRate,
        subscriptionPlugin("agy"),
      ),
    ).toBeNull();
    expect(
      bucketValue(
        { ...agy, cache_write_tokens: 100, cache_write_counted: 1 },
        distinctCacheRate,
        subscriptionPlugin("agy"),
      ),
    ).toBeCloseTo(0.00135, 10);
  });

  it("uses reported OpenCode cache_write, leaves null at zero, and enforces read + write bounds", () => {
    const opencode = counters("opencode", {
      cached_tokens: 100,
      cache_write_tokens: 100,
      cache_write_counted: 0,
    });
    expect(bucketValue(opencode, distinctCacheRate, subscriptionPlugin("opencode"))).toBeCloseTo(
      0.00105,
      10,
    );
    expect(
      bucketValue(
        { ...opencode, cache_write_tokens: null },
        distinctCacheRate,
        subscriptionPlugin("opencode"),
      ),
    ).toBeCloseTo(0.00095, 10);
    expect(
      bucketValue(
        counters("opencode", { input_tokens: 100, cached_tokens: 100, cache_write_tokens: 100 }),
        distinctCacheRate,
        subscriptionPlugin("opencode"),
      ),
    ).toBeNull();
  });
});

describe("protocol and quota visibility invariants", () => {
  it("keeps response source fields open to future protocol strings", () => {
    expect(() =>
      quotaResponseSchema.parse({
        generated_at: "2026-12-03T00:00:00Z",
        subjects: [
          {
            source: "future-source",
            account: "acct-sample-1",
            latest_valid: null,
            latest_attempt: null,
            anomalies: [],
          },
        ],
      }),
    ).not.toThrow();
    expect(() =>
      usageRangeResponseSchema.parse({
        rows: [],
        generated_at: "2026-12-03T00:00:00Z",
        timezone: "UTC",
        window: "24h",
        granularity: "hour",
        range_start: "2026-12-03T00:00:00Z",
        range_end: "2026-12-03T01:00:00Z",
        current_hour_start: "2026-12-03T00:00:00Z",
        bucket_attribution: "exact",
        bucket_attribution_note: null,
        series: [
          {
            account: null,
            source: "future-source",
            accounting_basis: "future-v1",
            unit_kind: "request",
            points: [],
            totals: {
              unit_count: 0,
              coverage_gaps: 0,
              input_tokens: null,
              input_counted: 0,
              cached_tokens: null,
              cached_counted: 0,
              uncached_tokens: null,
              uncached_counted: 0,
              cache_write_tokens: null,
              cache_write_counted: 0,
              output_tokens: null,
              output_counted: 0,
              reasoning_tokens: null,
              reasoning_counted: 0,
              cache_hit_rate: null,
              is_partial: false,
              partial_columns: [],
            },
          },
        ],
      }),
    ).not.toThrow();
  });

  it("still applies the 7-day active-window rule to OpenCode only", () => {
    const now = new Date("2026-12-03T12:00:00Z");
    const stale = new Date(now.getTime() - 8 * 86_400_000).toISOString();
    const fresh = new Date(now.getTime() - 6 * 86_400_000).toISOString();
    expect(isQuotaSubjectVisible(subject("opencode", stale), now, subscriptionPlugin)).toBe(false);
    expect(isQuotaSubjectVisible(subject("opencode", fresh), now, subscriptionPlugin)).toBe(true);
    expect(isQuotaSubjectVisible(subject("codex", stale), now, subscriptionPlugin)).toBe(true);
  });

  it("keeps AGY placeholder usage in totals under a null account without a slot", async () => {
    await clearDatabase();
    const bucketStart = new Date(Date.now() - HOUR_MS).toISOString();
    for (const [actorId, account] of [
      ["machine-a", "zz-usage-only"],
      ["machine-b", "default"],
      ["machine-c", "unattributed"],
    ] as const) {
      await seedUsageBucket({
        source: "agy",
        actorId,
        bucketStart,
        unitCount: 1,
        inputTokens: 1000,
        inputCounted: 1,
        outputTokens: 0,
        outputCounted: 1,
      });
      await env.DB.prepare("UPDATE usage_buckets SET account = ? WHERE actor_id = ?")
        .bind(account, actorId)
        .run();
    }

    const rangeResponse = await app.request(
      "https://bilan.example/api/v1/usage/range?tz=UTC&window=24h",
      {},
      env,
    );
    expect(rangeResponse.status).toBe(200);
    const range = usageRangeResponseSchema.parse(await rangeResponse.json());
    const agyRows = range.rows.filter((row) => row.source === "agy");
    expect(
      agyRows
        .filter((row) => row.account === null)
        .reduce((total, row) => total + row.unit_count, 0),
    ).toBe(2);
    expect(agyRows.find((row) => row.account === "Google#1")?.unit_count).toBe(1);
    expect(
      agyRows.some(
        (row) =>
          typeof row.account === "string" &&
          row.account !== "Google#1" &&
          row.account.startsWith("Google#"),
      ),
    ).toBe(false);
    const agySeries = range.series.filter((series) => series.source === "agy");
    expect(agySeries.find((series) => series.account === null)?.totals.unit_count).toBe(2);
    expect(agySeries.find((series) => series.account === "Google#1")?.totals.unit_count).toBe(1);

    const month = bucketStart.slice(0, 7);
    const overviewResponse = await app.request(
      `https://bilan.example/api/v1/overview?tz=UTC&month=${month}`,
      {},
      env,
    );
    expect(overviewResponse.status).toBe(200);
    const overview = overviewResponseSchema.parse(await overviewResponse.json());
    const agyUsageRows = overview.usage.rows.filter((row) => row.source === "agy");
    expect(
      agyUsageRows
        .filter((row) => row.account === null)
        .reduce((total, row) => total + row.unit_count, 0),
    ).toBe(2);
    expect(agyUsageRows.find((row) => row.account === "Google#1")?.unit_count).toBe(1);
    expect(
      agyUsageRows.some(
        (row) =>
          typeof row.account === "string" &&
          row.account !== "Google#1" &&
          row.account.startsWith("Google#"),
      ),
    ).toBe(false);

    const stored = await env.DB.prepare(
      "SELECT account, unit_count FROM usage_buckets WHERE source = 'agy' ORDER BY account",
    ).all<{ account: string; unit_count: number }>();
    expect(stored.results).toEqual([
      { account: "default", unit_count: 1 },
      { account: "unattributed", unit_count: 1 },
      { account: "zz-usage-only", unit_count: 1 },
    ]);
  });
});

describe("weekly SQL cache_write parity", () => {
  beforeEach(async () => {
    await clearDatabase();
  });

  it("leaves Codex weekly usage unpriced when cache_write is missing", async () => {
    await seedWeeklyCacheUsage({
      source: "codex",
      provider: "openai",
      model: "gpt-cache-fixture",
      bucketId: "codex",
      cacheWriteTokens: null,
      cacheWriteCounted: 0,
    });
    const response = await app.request(
      "https://bilan.example/api/v1/quotas/weekly-value?source=codex&weeks=1",
      {},
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      series: [
        {
          account: "ChatGPT#1",
          cycles: [{ used_percent: 20, observed_usd: null, status: "incomplete_pricing" }],
        },
      ],
    });
  });

  it("prices AGY weekly usage with null cache_write using the observed cache read rate", async () => {
    await seedWeeklyCacheUsage({
      source: "agy",
      provider: "google",
      model: "gemini-cache-fixture",
      bucketId: "Gemini Models",
      cacheWriteTokens: null,
      cacheWriteCounted: 0,
    });
    const response = await app.request(
      "https://bilan.example/api/v1/quotas/weekly-value?source=agy&weeks=1",
      {},
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      series: [
        {
          account: "Google#1",
          bucket_id: "Gemini Models",
          cycles: [
            {
              used_percent: 20,
              observed_usd: 0.00105,
              priced_ratio: 1,
              status: "ok",
            },
          ],
        },
      ],
    });
  });

  it("does not join an unknown observation pool to an unknown AGY usage model", async () => {
    await seedWeeklyCacheUsage({
      source: "agy",
      provider: "google",
      model: "unknown-fixture",
      bucketId: "legacy-pool",
      cacheWriteTokens: 100,
      cacheWriteCounted: 1,
    });
    const response = await app.request(
      "https://bilan.example/api/v1/quotas/weekly-value?source=agy&weeks=1",
      {},
      env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      series: [
        {
          account: "Google#1",
          bucket_id: "legacy-pool",
          cycles: [
            {
              used_percent: 20,
              observed_usd: null,
              priced_ratio: null,
              status: "incomplete_pricing",
              top_models: [],
              unpriced_models: [],
            },
          ],
        },
      ],
    });
  });
});
