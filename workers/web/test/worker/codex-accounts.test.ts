import {
  overviewResponseSchema,
  quotaResponseSchema,
  usageDailyResponseSchema,
  usageRangeResponseSchema,
} from "@bilan/shared/schemas";
import { env } from "cloudflare:test";
import { expect, it, vi } from "vitest";

import { app } from "../../src/worker/app";
import { clearDatabase, seedQuotaObservation, seedUsageBucket } from "./seed";

it("shares anonymous Codex labels across usage and quota without attributing legacy requests", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
  try {
    await clearDatabase();
    const first = "a".repeat(64);
    const second = "b".repeat(64);
    for (const [actorId, account, unitCount] of [
      ["machine-a", first, 2],
      ["machine-b", second, 3],
      ["machine-c", "default", 4],
    ] as const) {
      await seedUsageBucket({
        actorId,
        unitCount,
        bucketStart: "2026-12-10T10:00:00Z",
        inputTokens: unitCount * 1_000_000,
        inputCounted: unitCount,
        cachedTokens: 0,
        cachedCounted: unitCount,
        outputTokens: 0,
        outputCounted: unitCount,
      });
      await env.DB.prepare("UPDATE usage_buckets SET account = ? WHERE actor_id = ?")
        .bind(account, actorId)
        .run();
    }
    await seedQuotaObservation({
      source: "codex",
      account: second,
      sampleId: `early-${second}`,
      sampledAt: "2026-12-10T09:00:00Z",
      windows: [{ slot: "weekly", usedPercent: 0 }],
    });
    await seedQuotaObservation({
      source: "codex",
      account: second,
      sampleId: `sample-${second}`,
      sampledAt: "2026-12-10T11:00:00Z",
      windows: [{ slot: "weekly", usedPercent: 20 }],
    });

    async function get<T>(route: string, schema: { parse(value: unknown): T }): Promise<T> {
      const response = await app.request(`https://bilan.example/api/v1/${route}`, {}, env);
      expect(response.status).toBe(200);
      const raw = await response.text();
      expect(raw).not.toContain(first);
      expect(raw).not.toContain(second);
      return schema.parse(JSON.parse(raw));
    }

    const [overview, daily, range, quota, weekly] = await Promise.all([
      get("overview?tz=UTC&month=2026-12", overviewResponseSchema),
      get("usage/daily?tz=UTC&month=2026-12", usageDailyResponseSchema),
      get("usage/range?tz=UTC&window=24h", usageRangeResponseSchema),
      get("quotas", quotaResponseSchema),
      get("quotas/weekly-value", { parse: (value) => value }),
    ]);
    for (const rows of [overview.usage.rows, daily.rows, range.rows]) {
      expect(new Map(rows.map((row) => [row.account, row.unit_count]))).toEqual(
        new Map<string | null, number>([
          ["ChatGPT#1", 2],
          ["ChatGPT#2", 3],
          [null, 4],
        ]),
      );
    }
    expect(new Set(range.series.map((series) => series.account))).toEqual(
      new Set(["ChatGPT#1", "ChatGPT#2", null]),
    );
    expect(overview.quotas.subjects[0]?.account).toBe("ChatGPT#2");
    expect(quota.subjects[0]?.account).toBe("ChatGPT#2");
    expect(weekly).toMatchObject({
      series: [{ account: "ChatGPT#2", cycles: [{ observed_usd: 3.75, used_percent: 20 }] }],
    });
  } finally {
    vi.useRealTimers();
  }
});
