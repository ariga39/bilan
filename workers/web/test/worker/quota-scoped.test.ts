import { createDb } from "@bilan/shared/db";
import { env } from "cloudflare:test";
import { expect, it } from "vitest";

import { app } from "../../src/worker/app";
import { quotaHistoryPage } from "../../src/worker/quota/history";
import { weeklyResetSamples } from "../../src/worker/quota/resets";
import { clearDatabase, seedQuotaObservation } from "./seed";

const get = (path: string) => app.request(`https://bilan.example/api/v1/quotas/${path}`, {}, env);

it("scopes history to the requested window and keeps exact reset and null boundaries in UTC buckets", async () => {
  await clearDatabase();
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const stamp = (time: string) => `${day}T${time}:00Z`;
  for (const [time, used] of [
    ["10:01", 4],
    ["10:02", 7],
    ["10:10", 13],
    ["10:11", 20],
    ["10:20", null],
    ["10:21", null],
    ["10:23", 21],
    ["10:28", 24],
    ["10:30", 25],
    ["10:31", 26],
    ["10:32", 3],
    ["10:37", 7],
    ["10:38", 9],
    ["11:01", 10],
    ["11:02", 11],
    ["12:02", 12],
  ] as const) {
    await seedQuotaObservation({
      source: "agy",
      account: "acct-sample-1",
      sampleId: time,
      sampledAt: stamp(time),
      ingestedAt: stamp(time),
      windows: [
        {
          slot: "gemini-weekly",
          bucketId: "Gemini Models",
          usedPercent: used,
          resetsAt: stamp("10:30"),
        },
        { slot: "five-hour", bucketId: "Gemini Models", usedPercent: 2, windowDurationMins: 300 },
      ],
    });
  }

  expect((await get("history?range=7d&window=7d")).status).toBe(400);
  const response = await get("history?source=agy&range=7d&window=7d");
  expect(response.status).toBe(200);
  const json = await response.text();
  expect(json).not.toContain("acct-sample-1");
  expect(JSON.parse(json)).toMatchObject({
    available_windows: [{ account: "Google#1", windows: ["7d", "5h"] }],
    series: [
      {
        account: "Google#1",
        points: [
          { sampled_at: stamp("10:01"), used_percent: 4 },
          { sampled_at: stamp("10:11"), used_percent: 20 },
          { sampled_at: stamp("10:20"), used_percent: null },
          { sampled_at: stamp("10:21"), used_percent: null },
          { sampled_at: stamp("10:23"), used_percent: 21 },
          { sampled_at: stamp("10:28"), used_percent: 24 },
          { sampled_at: stamp("10:30"), reset_before: true },
          { sampled_at: stamp("10:31"), used_percent: 26 },
          { sampled_at: stamp("10:32"), reset_before: true },
          { sampled_at: stamp("10:38"), used_percent: 9 },
          { sampled_at: stamp("11:02"), used_percent: 11 },
          { sampled_at: stamp("12:02"), used_percent: 12 },
        ],
      },
    ],
    resets: [
      { kind: "mid_cycle_reset", window_start: stamp("10:31"), detected_at: stamp("10:32") },
      { kind: "scheduled_reset", window_start: stamp("10:28"), detected_at: stamp("10:30") },
    ],
  });
  const resets = await get("resets?source=agy&limit=1");
  expect(resets.status).toBe(200);
  expect(await resets.json()).toMatchObject({
    resets: [{ account: "Google#1", kind: "mid_cycle_reset", detected_at: stamp("10:32") }],
  });
});

it("reports the first observed consumption deadline after weekly refills without crossing rollovers", async () => {
  await clearDatabase();
  const base = Date.now() - 3_600_000;
  const at = (minute: number) => new Date(base + minute * 60_000).toISOString();
  for (const source of ["agy", "codex"] as const) {
    for (const [minute, used, deadline] of [
      [0, 25, 30],
      [1, 0, 30],
      [2, 0, 30],
      [3, 1, source === "agy" ? 90 : 30],
      [4, 20, 10],
      [5, 0, 10],
      [11, 3, 90],
    ] as const) {
      await seedQuotaObservation({
        source,
        account: "account-a",
        sampleId: source + minute,
        sampledAt: at(minute),
        windows: [{ slot: "weekly", bucketId: "pool", usedPercent: used, resetsAt: at(deadline) }],
      });
    }
  }
  expect(await (await get("resets?midCycleOnly=true")).json()).toMatchObject({
    resets: [
      { source: "agy", detected_at: at(5), first_consumption: null },
      { source: "codex", detected_at: at(5), first_consumption: null },
      {
        source: "agy",
        after_resets_at: at(30),
        first_consumption: { sampled_at: at(3), resets_at: at(90) },
      },
      {
        source: "codex",
        after_resets_at: at(30),
        first_consumption: { sampled_at: at(3), resets_at: at(30) },
      },
    ],
  });
});

it("uses the source/status/time index for a 90d history query", async () => {
  const query = quotaHistoryPage(
    createDb(env.DB),
    {
      source: "opencode",
      range: "90d",
      window: "7d",
    },
    new Date(),
    ["key-fp-1"],
  ).toSQL();
  const { results } = await env.DB.prepare("EXPLAIN QUERY PLAN " + query.sql)
    .bind(...query.params)
    .all<{ detail: string }>();
  const plan = results.map(({ detail }) => detail).join("\n");
  expect(plan).toContain("idx_quota_obs_source_status_time");
  expect(plan).not.toMatch(/SCAN quota_observations/u);
});

it("uses the source/status/time index for the corrected weekly AGY reset query", async () => {
  const query = weeklyResetSamples(
    createDb(env.DB),
    { range: "7d", source: "agy" },
    new Date(),
  ).toSQL();
  const { results } = await env.DB.prepare("EXPLAIN QUERY PLAN " + query.sql)
    .bind(...query.params)
    .all<{ detail: string }>();
  const plan = results.map(({ detail }) => detail).join("\n");
  expect(plan).toContain("idx_quota_obs_source_status_time");
  expect(plan).not.toMatch(/SCAN quota_observations/u);
});

it("keeps active Go labels stable, including failed recent attempts, and excludes expired or anomalous keys", async () => {
  await clearDatabase();
  const now = Date.now();
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
  for (const [account, age] of [
    ["key-fp-1", 8],
    ["key-fp-2", 8],
    ["key-fp-3", 8],
    ["key-fp-4", 3],
  ] as const) {
    await seedQuotaObservation({
      account,
      source: "opencode",
      sampleId: account,
      sampledAt: ago(age),
      windows: [{ slot: "weekly", bucketId: account, usedPercent: 20 }],
    });
  }
  await seedQuotaObservation({
    account: "key-fp-2",
    source: "opencode",
    sampleId: "recent-error",
    sampledAt: ago(1),
    status: "error",
    windows: [],
  });
  await seedQuotaObservation({
    account: "key-fp-3",
    source: "opencode",
    sampleId: "recent-anomaly",
    sampledAt: ago(1),
    ingestedAt: ago(2),
    status: "ok",
    windows: [],
  });
  const response = await app.request(
    "https://bilan.example/api/v1/quotas/history?source=opencode&range=90d&window=7d",
    {},
    env,
  );
  expect(response.status).toBe(200);
  const json = await response.text();
  expect(json).not.toMatch(/key-fp-/u);
  expect(JSON.parse(json)).toMatchObject({
    series: [
      { account: "Go#2", bucket_id: "Go#2" },
      { account: "Go#4", bucket_id: "Go#4" },
    ],
  });
});

it("uses the same anonymous AGY and Go labels in every quota API and projects balance accounts", async () => {
  await clearDatabase();
  const now = Date.now();
  const stamp = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
  for (const [source, account] of [
    ["agy", "acct-sample-1"],
    ["opencode", "key-fp-1"],
  ] as const) {
    for (const [hours, used] of [
      [2, 40],
      [1, 0],
    ] as const) {
      await seedQuotaObservation({
        source,
        account,
        sampleId: account + "-" + hours,
        observerMachine: account + "-observer",
        sampledAt: stamp(hours),
        windows: [{ bucketId: account, slot: "weekly", label: account, usedPercent: used }],
      });
    }
  }
  await env.DB.prepare(`INSERT INTO balance_snapshots
    (producer_id, provider, account, currency, sampled_at, ingested_at, total_balance)
    VALUES ('fixture', 'openrouter', 'acct-balance-1', 'USD', ?, ?, 1)`)
    .bind(stamp(1), stamp(1))
    .run();
  for (const [route, labels] of [
    ["overview", ["Google#1", "Go#1", "openrouter#1"]],
    ["quotas", ["Google#1", "Go#1"]],
    ["quotas/history?source=agy", ["Google#1"]],
    ["quotas/history?source=opencode", ["Go#1"]],
    ["quotas/weekly-value?source=agy", ["Google#1"]],
    ["quotas/resets?range=7d", ["Google#1", "Go#1"]],
    ["balances/history?provider=openrouter", ["openrouter#1"]],
  ] as const) {
    const response = await app.request("https://bilan.example/api/v1/" + route, {}, env);
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toMatch(/acct-|key-fp-/u);
    for (const label of labels) {
      expect(body).toContain(label);
    }
  }
});

it("keeps exact reset neighbors when a continuous run spans two D1 pages", async () => {
  await clearDatabase();
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const start = Date.parse(day + "T09:00:00Z");
  const at = (seconds: number) => new Date(start + seconds * 1000).toISOString();
  await env.DB.batch([
    env.DB.prepare(`WITH RECURSIVE samples(n) AS (
      VALUES (0) UNION ALL SELECT n + 1 FROM samples WHERE n < 8002
    )
    INSERT INTO quota_observations (producer_id, sample_id, source, account, sampled_at, status, ingested_at)
    SELECT 'fixture', printf('%05d', n), 'opencode', 'key-fp-1',
      strftime('%Y-%m-%dT%H:%M:%fZ', ?, printf('+%d seconds', n)), 'ok', ?
    FROM samples`).bind(at(0), at(8002)),
    env.DB.prepare(`INSERT INTO quota_windows
      (producer_id, sample_id, bucket_id, slot, remaining_percent, resets_at)
      SELECT producer_id, sample_id, 'key-fp-1', 'weekly', 80, ?
      FROM quota_observations WHERE producer_id = 'fixture'`).bind(at(8000)),
  ]);
  const history = await get("history?source=opencode&range=90d&window=7d");
  expect(history.status).toBe(200);
  const body: unknown = await history.json();
  expect(body).toMatchObject({
    series: [
      {
        account: "Go#1",
        points: [
          { sampled_at: at(0), reset_before: false },
          { sampled_at: at(7999), reset_before: false },
          { sampled_at: at(8000), reset_before: true },
          { sampled_at: at(8002), reset_before: false },
        ],
      },
    ],
    resets: [{ kind: "scheduled_reset", window_start: at(7999), detected_at: at(8000) }],
  });
  const resets = await get("resets?source=opencode&range=7d&window=7d");
  expect(resets.status).toBe(200);
  expect(await resets.json()).toMatchObject({
    resets: [{ kind: "scheduled_reset", window_start: at(7999), detected_at: at(8000) }],
  });
});

it("defaults to the newest 50 reset events and rejects out-of-bounds queries", async () => {
  await clearDatabase();
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const start = Date.parse(day + "T09:00:00Z");
  const at = (seconds: number) => new Date(start + seconds * 1000).toISOString();
  await env.DB.batch([
    env.DB.prepare(`WITH RECURSIVE samples(n) AS (
      VALUES (0) UNION ALL SELECT n + 1 FROM samples WHERE n < 119
    )
    INSERT INTO quota_observations (producer_id, sample_id, source, account, sampled_at, status, ingested_at)
    SELECT 'fixture', CAST(n AS TEXT), 'codex', 'acct-sample-1',
      strftime('%Y-%m-%dT%H:%M:%fZ', ?, printf('+%d seconds', n)), 'ok', ?
    FROM samples`).bind(at(0), at(119)),
    env.DB.prepare(`INSERT INTO quota_windows
      (producer_id, sample_id, bucket_id, slot, used_percent)
      SELECT producer_id, sample_id, 'Codex', 'weekly',
        CASE WHEN CAST(sample_id AS INTEGER) % 2 = 0 THEN 40 ELSE 0 END
      FROM quota_observations WHERE producer_id = 'fixture'`),
  ]);
  const response = await get("resets");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    resets: Array.from({ length: 50 }, (_, index) => ({
      account: "ChatGPT#1",
      kind: "mid_cycle_reset",
      detected_at: at(119 - 2 * index),
    })),
  });
  expect((await get("resets?limit=201")).status).toBe(400);
  expect((await get("weekly-value")).status).toBe(400);
  expect((await get("weekly-value?source=opencode")).status).toBe(400);
});
