import { quotaResponseSchema, usageRangeResponseSchema } from "@bilan/shared/schemas";
import { env } from "cloudflare:test";
import { expect, it, vi } from "vitest";

import { overviewResponseSchema } from "../../src/schemas";
import { app } from "../../src/worker/app";
import { clearDatabase, seedQuotaObservation, seedUsageBucket } from "./seed";

it("shows the same Go key labels for quota and usage without assigning legacy traffic to a key", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
  try {
    await clearDatabase();
    const first = "aaaaaaaaaaaa";
    const second = "bbbbbbbbbbbb";
    for (const [account, count] of [
      [first, 2],
      [second, 3],
      ["default", 1],
    ] as const) {
      await seedUsageBucket({
        source: "opencode",
        account,
        actorKind: "identity",
        actorId: "legacy",
        model: "deepseek-chat",
        accountingBasis: "orihsus-audit-v1",
        bucketStart: "2026-12-10T10:00:00Z",
        unitCount: count,
        inputTokens: count * 100,
        inputCounted: count,
      });
    }
    await seedQuotaObservation({
      source: "opencode",
      account: second,
      sampleId: "sample",
      sampledAt: "2026-12-10T11:00:00Z",
      windows: [{ slot: "weekly", usedPercent: 20 }],
    });
    async function get(route: string) {
      const response = await app.request(`https://bilan.example/api/v1/${route}`, {}, env);
      expect(response.status).toBe(200);
      const raw = await response.text();
      expect(raw).not.toContain(first);
      expect(raw).not.toContain(second);
      return JSON.parse(raw) as unknown;
    }
    const range = usageRangeResponseSchema.parse(await get("usage/range?tz=UTC&window=24h"));
    const overview = overviewResponseSchema.parse(await get("overview?tz=UTC&month=2026-12"));
    for (const rows of [range.rows, overview.usage.rows]) {
      expect(rows).toHaveLength(3);
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ account: "Go#1", actor_id: "legacy", input_tokens: 200 }),
          expect.objectContaining({ account: "Go#2", actor_id: "legacy", input_tokens: 300 }),
          expect.objectContaining({ account: null, unit_count: 1 }),
        ]),
      );
    }
    expect(new Set(range.series.map((item) => item.account))).toEqual(
      new Set(["Go#1", "Go#2", null]),
    );
    expect(quotaResponseSchema.parse(await get("quotas")).subjects[0]?.account).toBe("Go#2");
  } finally {
    vi.useRealTimers();
  }
});
