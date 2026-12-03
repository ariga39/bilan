import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";

import { app } from "../../src/worker/app";

const HOUR = 3_600_000;
const base = Math.floor(Date.now() / HOUR) * HOUR - 72 * HOUR;
const at = (hours: number) => new Date(base + hours * HOUR).toISOString();
const account = "private-codex-hash";

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM quota_observations"),
    env.DB.prepare("DELETE FROM usage_buckets"),
  ]);
});

async function sample(
  time: number,
  used: number | null,
  reset: number,
  options: {
    account?: string;
    anomaly?: string;
    ingested?: number;
    remaining?: number;
    status?: string;
  } = {},
) {
  const id = `${options.account ?? account}-${time}`;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO quota_observations
      (producer_id, sample_id, source, account, sampled_at, status, time_anomaly, ingested_at)
      VALUES ('fixture', ?, 'codex', ?, ?, ?, ?, ?)`).bind(
      id,
      options.account ?? account,
      at(time),
      options.status ?? "ok",
      options.anomaly ?? null,
      at(options.ingested ?? time),
    ),
    env.DB.prepare(`INSERT INTO quota_windows
      (producer_id, sample_id, bucket_id, slot, window_duration_mins, used_percent, remaining_percent, resets_at)
      VALUES ('fixture', ?, 'codex', 'weekly', NULL, ?, ?, ?)`).bind(
      id,
      used,
      options.remaining ?? null,
      at(reset),
    ),
  ]);
}

it("returns anonymous history, compresses plateaus and reports actual rollover and mid-cycle drops", async () => {
  await sample(-500, 5, 0, { account: "older-private-account" });
  await sample(1, 20, 20);
  await sample(2, null, 20, { remaining: 80 });
  await sample(3, 20, 20);
  await sample(4, 21, 10);
  await sample(5, null, 10);
  await sample(6, 0, 10, { anomaly: "future_clock_skew" });
  await sample(7, 0, 10, { ingested: 6 });
  await sample(8, 0, 10, { status: "error" });
  await sample(11, 25, 170);
  await sample(12, 15, 170);
  await sample(13, 5, 170);

  const response = await app.request(
    "https://bilan.example/api/v1/quotas/history?source=codex&range=7d",
    {},
    env,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body: unknown = await response.json();
  expect(JSON.stringify(body)).not.toContain(account);
  expect(body).toMatchObject({
    series: [
      {
        account: "ChatGPT#2",
        points: [
          { sampled_at: at(1), reset_before: false },
          { sampled_at: at(3), reset_before: false },
          { sampled_at: at(4), reset_before: false },
          { sampled_at: at(5), used_percent: null, remaining_percent: null },
          { sampled_at: at(11), reset_before: true },
          { sampled_at: at(12), reset_before: true },
          { sampled_at: at(13), reset_before: true },
        ],
      },
    ],
    resets: [
      { account: "ChatGPT#2", kind: "mid_cycle_reset", reset_scope: "full", detected_at: at(13) },
      { kind: "mid_cycle_reset", reset_scope: "partial", detected_at: at(12) },
      { kind: "scheduled_reset", reset_scope: null, window_start: at(4), detected_at: at(11) },
    ],
  });
});

async function usage(
  time: number,
  model: string,
  units: number,
  owner = account,
  source = "codex",
) {
  await env.DB.prepare(`INSERT INTO usage_buckets
     (producer_id, source, account, actor_kind, model, bucket_start, unit_kind, unit_count,
      input_tokens, input_counted, cached_tokens, cached_counted, output_tokens, output_counted,
      accounting_basis, updated_at)
     VALUES ('fixture', ?, ?, 'host', ?, ?, ?, ?, 1000000, ?, 0, ?, 0, ?, 'fixture-v1', ?)`)
    .bind(
      source,
      owner,
      model,
      at(time),
      source === "agy" ? "step" : "request",
      units,
      units,
      units,
      units,
      at(time),
    )
    .run();
}

it("values only clean, attributed hours and applies pricing and consumption thresholds to whole cycles", async () => {
  await sample(0.5, 0, 30);
  await sample(3.5, 6, 24); // Schedule drift, then a mid-cycle reset.
  await sample(5.5, 0, 24);
  await sample(8, 6, 24);
  await sample(25, 9, 39);
  await sample(27, 21, 39);
  await sample(40, 1, 180);
  await sample(42, 8, 180);
  await usage(0, "gpt-5.1-codex", 1); // Starts before the observed segment.
  await usage(1, "gpt-5.1-codex", 4);
  await usage(2, "unknown-fixture", 2);
  await usage(3, "gpt-5.1-codex", 1); // Intersects the reset gap.
  await usage(6, "gpt-5.1-codex", 4);
  await usage(8, "gpt-5.1-codex", 1); // At segment end, inside the rollover gap.
  await usage(6, "gpt-5.1-codex", 50, "default");
  await usage(6, "gpt-5.1-codex", 50, "unattributed");
  await usage(25, "gpt-5.1-codex", 7);
  await usage(26, "unpriced-next-cycle", 3);

  const response = await app.request("https://bilan.example/api/v1/quotas/weekly-value", {}, env);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body: unknown = await response.json();
  expect(JSON.stringify(body)).not.toContain(account);
  expect(body).toMatchObject({
    series: [
      {
        account: "ChatGPT#1",
        cycles: [
          {
            started_at: at(0.5),
            ended_at: at(8),
            used_percent: 12,
            segment_count: 2,
            mid_cycle_resets: 1,
            status: "partial",
            observed_usd: 2.5,
            priced_ratio: 0.8,
            unpriced_models: ["unknown-fixture"],
            top_models: [
              { model: "gpt-5.1-codex", share: 0.8 },
              { model: "unknown-fixture", share: 0.2 },
            ],
          },
          {
            started_at: at(25),
            ended_at: at(27),
            status: "incomplete_pricing",
            priced_ratio: 0.7,
            implied_weekly_usd: null,
          },
          {
            started_at: at(40),
            ended_at: at(42),
            status: "insufficient_sample",
            in_progress: true,
            observed_usd: null,
            implied_weekly_usd: null,
          },
        ],
      },
    ],
  });
});

it("keeps reset neighbors and missing boundaries across a production-sized OpenCode plateau", async () => {
  const count = 228_069;
  const end = new Date(base).toISOString();
  const reset = new Date(base - 900_000).toISOString();
  const first = new Date(base - (count - 1) * 30_000).toISOString();
  await env.DB.batch([
    env.DB.prepare(`WITH RECURSIVE samples(n) AS (
        VALUES (0) UNION ALL SELECT n + 1 FROM samples WHERE n < ?
      )
      INSERT INTO quota_observations
        (producer_id, sample_id, source, account, sampled_at, status, ingested_at)
      SELECT 'large-fixture', printf('%06d', n), 'opencode', 'key-fp-test',
        strftime('%Y-%m-%dT%H:%M:%fZ', ?, printf('-%d seconds', n * 30)), 'ok', ?
      FROM samples`).bind(count - 1, end, end),
    env.DB.prepare(`INSERT INTO quota_windows
        (producer_id, sample_id, bucket_id, slot, remaining_percent, resets_at)
      SELECT producer_id, sample_id, 'key-fp-test', 'weekly',
        CASE WHEN CAST(sample_id AS INTEGER) BETWEEN 10 AND 15 THEN NULL ELSE 80 END, ?
      FROM quota_observations WHERE producer_id = 'large-fixture'`).bind(reset),
  ]);

  const response = await app.request(
    "https://bilan.example/api/v1/quotas/history?source=opencode&range=90d",
    {},
    env,
  );
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  const stamp = (seconds: number) => new Date(base - seconds * 1000).toISOString();
  expect(JSON.stringify(body)).not.toContain("key-fp-test");
  expect(body).toMatchObject({
    series: [
      {
        account: "Go#1",
        bucket_id: "Go#1",
        points: [
          { sampled_at: first, remaining_percent: 80, reset_before: false },
          { sampled_at: stamp(930), remaining_percent: 80, reset_before: false },
          { sampled_at: reset, remaining_percent: 80, reset_before: true },
          { sampled_at: stamp(480), remaining_percent: 80, reset_before: false },
          { sampled_at: stamp(450), remaining_percent: null, reset_before: false },
          { sampled_at: stamp(300), remaining_percent: null, reset_before: false },
          { sampled_at: stamp(270), remaining_percent: 80, reset_before: false },
          { sampled_at: end, remaining_percent: 80, reset_before: false },
        ],
      },
    ],
    resets: [{ kind: "scheduled_reset", window_start: stamp(930), detected_at: reset }],
  });
}, 30_000);

it("prices each attributed AGY model pool separately and prioritizes a known window duration", async () => {
  const owner = "agy-private-fixture";
  const statements = [];
  for (const [hour, remaining] of [
    [1, 90],
    [5, 70],
  ] as const) {
    const id = `agy-${hour}`;
    statements.push(
      env.DB.prepare(`INSERT INTO quota_observations
      (producer_id, sample_id, source, account, sampled_at, status, ingested_at)
      VALUES ('fixture', ?, 'agy', ?, ?, 'ok', ?)`).bind(id, owner, at(hour), at(hour)),
    );
    for (const [pool, slot, duration] of [
      ["Gemini Models", "test-long-window", 10_080],
      ["Claude and GPT models", "3p-weekly", null],
      ["Gemini Models", "weekly", 300],
    ] as const) {
      statements.push(
        env.DB.prepare(`INSERT INTO quota_windows
        (producer_id, sample_id, bucket_id, slot, window_duration_mins, remaining_percent, resets_at)
        VALUES ('fixture', ?, ?, ?, ?, ?, ?)`).bind(id, pool, slot, duration, remaining, at(100)),
      );
    }
  }
  statements.push(
    env.DB.prepare(`INSERT INTO model_rates
    (provider, model, effective_from, source, input_per_mtok, output_per_mtok, updated_at)
    VALUES ('google', 'gemini-fixture', ?, 'manual', 2, 0, ?),
           ('anthropic', 'claude-fixture', ?, 'manual', 3, 0, ?)`).bind(at(0), at(0), at(0), at(0)),
  );
  await env.DB.batch(statements);
  await usage(1, "gemini-fixture", 2, owner, "agy");
  await usage(2, "claude-fixture", 1, owner, "agy");
  await usage(2, "gemini-fixture", 4, "other-account", "agy");
  await usage(5, "gemini-fixture", 4, owner, "agy"); // Exactly at the final observation.

  const response = await app.request(
    "https://bilan.example/api/v1/quotas/weekly-value?weeks=1",
    {},
    env,
  );
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(JSON.stringify(body)).not.toContain(owner);
  expect(body).toMatchObject({
    series: expect.arrayContaining([
      {
        source: "agy",
        account: "Google#1",
        bucket_id: "Gemini Models",
        slot: "test-long-window",
        cycles: [
          expect.objectContaining({
            status: "ok",
            used_percent: 20,
            observed_usd: 2,
            implied_weekly_usd: 10,
            top_models: [{ model: "gemini-fixture", share: 1 }],
          }),
        ],
      },
      {
        source: "agy",
        account: "Google#1",
        bucket_id: "Claude and GPT models",
        slot: "3p-weekly",
        cycles: [
          expect.objectContaining({
            status: "ok",
            used_percent: 20,
            observed_usd: 3,
            implied_weekly_usd: 15,
            top_models: [{ model: "claude-fixture", share: 1 }],
          }),
        ],
      },
    ]),
  });
  expect(body).toMatchObject({ series: [expect.anything(), expect.anything()] });
});
