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

it("returns anonymous history, preserves hourly samples and reports actual rollover and mid-cycle drops", async () => {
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
          { sampled_at: at(2), reset_before: false },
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

async function intervalTotal(
  model: string,
  intervalStart: number,
  intervalEnd: number,
  hour: number,
  units = 1,
  options: {
    producer?: string;
    owner?: string;
    priceable?: number;
    intervalEndOverride?: number;
  } = {},
) {
  await env.DB.prepare(`INSERT INTO usage_interval_totals
    (producer_id, source, account, model, unit_kind, accounting_basis,
     interval_start, interval_end, bucket_start, priceable_flag,
     unit_count, coverage_gaps, input_tokens, input_counted, cached_tokens, cached_counted,
     cache_write_tokens, cache_write_counted, output_tokens, output_counted, updated_at)
    VALUES (?, 'codex', ?, ?, 'request', 'fixture-v1', ?, ?, ?, ?, ?, 0, ?, ?, 0, ?, NULL, 0, 0, ?, ?)`)
    .bind(
      options.producer ?? "fixture",
      options.owner ?? account,
      model,
      at(intervalStart),
      at(options.intervalEndOverride ?? intervalEnd),
      at(hour),
      options.priceable ?? 1,
      units,
      1_000_000 * units,
      units,
      units,
      units,
      at(hour),
    )
    .run();
}

it("leaves a sparse Codex exhaustion transition unprojected and resumes after reset", async () => {
  await sample(0, 50, 10);
  await sample(2.5, null, 10, { remaining: 0 });
  await sample(8, 100, 10);
  await sample(11, 0, 180);
  await sample(15, 25, 180);
  await usage(1, "gpt-5.1-codex", 1); // Could be subscription or extra credit.
  await usage(2, "gpt-5.1-codex", 1); // Straddles the exhaustion observation.
  await usage(4, "credits-fixture", 1);
  await usage(6, "gpt-5.1-codex", 1);
  await usage(12, "gpt-5.1-codex", 1);

  const response = await app.request(
    "https://bilan.example/api/v1/quotas/weekly-value?source=codex",
    {},
    env,
  );
  expect(await response.json()).toMatchObject({
    series: [
      {
        cycles: [
          {
            ended_at: at(8),
            observed_usd: null,
            implied_weekly_usd: null,
            projection_basis_started_at: at(0),
            projection_basis_ended_at: at(0),
            projection_basis_percent: 0,
            projection_source: "unavailable",
            projection_complete: false,
            status: "insufficient_sample",
            priced_ratio: null,
            unpriced_models: [],
          },
          {
            observed_usd: 1.25,
            implied_weekly_usd: 5,
            projection_basis_percent: 25,
            projection_source: "cycle",
            projection_complete: true,
            status: "ok",
          },
        ],
      },
    ],
  });
});

it("uses exact replay totals for a matched pre-exhaustion basis and restores boundary usage", async () => {
  await sample(-10, 100, 0); // Previous cycle, ended by the scheduled reset at 0.
  await sample(0, 0, 100);
  await sample(6, 40, 100);
  await sample(12, 65, 100);
  await sample(18, 78, 100);
  await sample(23.75, 92, 100); // Last reading below full.
  await sample(24.25, 100, 100); // First full reading.
  await sample(40, 100, 100);
  await usage(1, "codex-basis-fixture", 1); // Establishes the contributing producer.
  for (let hour = 1; hour <= 23; hour += 1) {
    await intervalTotal("codex-basis-fixture", 0, 23.75, hour);
  }
  // A later row for the exhausted interval must not leak into the matched basis.
  await intervalTotal("codex-basis-fixture", 0, 23.75, 24, 100, { intervalEndOverride: 24.25 });
  await env.DB.prepare(`INSERT INTO model_rates
    (provider, model, effective_from, source, input_per_mtok, output_per_mtok, updated_at)
    VALUES ('openai', 'codex-basis-fixture', ?, 'manual', 2, 0, ?)`)
    .bind(at(0), at(0))
    .run();

  const response = await app.request(
    "https://bilan.example/api/v1/quotas/weekly-value?source=codex",
    {},
    env,
  );
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(JSON.stringify(body)).not.toContain(account);
  expect(body).toMatchObject({
    series: [
      {
        account: "ChatGPT#1",
        cycles: [
          {
            started_at: at(-10),
            ended_at: at(-10),
            observed_usd: null,
            implied_weekly_usd: null,
            status: "insufficient_sample",
          },
          {
            started_at: at(0),
            ended_at: at(40),
            started_by_reset: { kind: "scheduled_reset", reset_scope: null },
            in_progress: true,
            used_percent: 100,
            observed_usd: 46,
            implied_weekly_usd: 50,
            projection_basis_started_at: at(0),
            projection_basis_ended_at: at(23.75),
            projection_basis_percent: 92,
            projection_source: "interval_totals",
            projection_complete: false,
            priced_ratio: 1,
            status: "ok",
            top_models: [{ model: "codex-basis-fixture", share: 1 }],
            unpriced_models: [],
          },
        ],
      },
    ],
  });
});

it("requires every contributing producer before using replay totals", async () => {
  await sample(0, 0, 100);
  await sample(23.75, 92, 100);
  await sample(24.25, 100, 100);
  await usage(1, "codex-producer-fixture", 1);
  await env.DB.prepare(`INSERT INTO usage_buckets
    (producer_id, source, account, actor_kind, model, bucket_start, unit_kind, unit_count,
     input_tokens, input_counted, cached_tokens, cached_counted, output_tokens, output_counted,
     accounting_basis, updated_at)
    VALUES ('fixture-b', ?, ?, 'host', ?, ?, 'request', 1, 1000000, 1, 0, 1, 0, 1, 'fixture-v1', ?)`)
    .bind("codex", account, "codex-producer-fixture", at(1), at(1))
    .run();
  for (let hour = 1; hour <= 23; hour += 1) {
    await intervalTotal("codex-producer-fixture", 0, 23.75, hour, 1, { producer: "fixture" });
  }
  await env.DB.prepare(`INSERT INTO model_rates
    (provider, model, effective_from, source, input_per_mtok, output_per_mtok, updated_at)
    VALUES ('openai', 'codex-producer-fixture', ?, 'manual', 2, 0, ?)`)
    .bind(at(0), at(0))
    .run();

  const response = await app.request(
    "https://bilan.example/api/v1/quotas/weekly-value?source=codex",
    {},
    env,
  );
  expect(await response.json()).toMatchObject({
    series: [
      {
        cycles: [
          {
            used_percent: 100,
            observed_usd: 4,
            implied_weekly_usd: 4 / 0.92,
            projection_basis_started_at: at(0),
            projection_basis_ended_at: at(23.75),
            projection_basis_percent: 92,
            projection_source: "hourly_fallback",
            projection_complete: false,
            priced_ratio: 1,
            status: "partial",
            top_models: [{ model: "codex-producer-fixture", share: 1 }],
          },
        ],
      },
    ],
  });
});

it("keeps an ordinary hourly estimate when the pre-exhaustion basis is hour-aligned", async () => {
  await sample(0, 0, 100);
  await sample(18, 70, 100);
  await sample(23, 88, 100); // Last reading below full, on an hour boundary.
  await sample(24, 100, 100); // First full reading, on the next hour boundary.
  await sample(40, 100, 100);
  for (let hour = 1; hour <= 23; hour += 1) {
    await usage(hour, "codex-aligned-fixture", 1);
  }
  await env.DB.prepare(`INSERT INTO model_rates
    (provider, model, effective_from, source, input_per_mtok, output_per_mtok, updated_at)
    VALUES ('openai', 'codex-aligned-fixture', ?, 'manual', 2, 0, ?)`)
    .bind(at(0), at(0))
    .run();

  const response = await app.request(
    "https://bilan.example/api/v1/quotas/weekly-value?source=codex",
    {},
    env,
  );
  expect(await response.json()).toMatchObject({
    series: [
      {
        cycles: [
          {
            used_percent: 100,
            observed_usd: 44,
            implied_weekly_usd: 50,
            projection_basis_started_at: at(0),
            projection_basis_ended_at: at(23),
            projection_basis_percent: 88,
            projection_source: "hourly_aligned",
            projection_complete: false,
            priced_ratio: 1,
            status: "ok",
            top_models: [{ model: "codex-aligned-fixture", share: 1 }],
            unpriced_models: [],
          },
        ],
      },
    ],
  });
});

it("keeps the observed cycle delta when the start sample is nonzero", async () => {
  await sample(10, 50, 100);
  await sample(20, 90, 100);
  await sample(21, 100, 100);
  await sample(40, 100, 100);
  for (let hour = 10; hour <= 19; hour += 1) {
    await usage(hour, "codex-nonzero-fixture", 1);
  }
  await env.DB.prepare(`INSERT INTO model_rates
    (provider, model, effective_from, source, input_per_mtok, output_per_mtok, updated_at)
    VALUES ('openai', 'codex-nonzero-fixture', ?, 'manual', 2, 0, ?)`)
    .bind(at(0), at(0))
    .run();

  const response = await app.request(
    "https://bilan.example/api/v1/quotas/weekly-value?source=codex",
    {},
    env,
  );
  expect(await response.json()).toMatchObject({
    series: [
      {
        cycles: [
          {
            used_percent: 50,
            observed_usd: 20,
            implied_weekly_usd: 50,
            projection_basis_started_at: at(10),
            projection_basis_ended_at: at(20),
            projection_basis_percent: 40,
            projection_source: "hourly_aligned",
            projection_complete: false,
            priced_ratio: 1,
            status: "ok",
          },
        ],
      },
    ],
  });
});

it("uses a trustworthy aligned interior span when start and exhaustion are unaligned", async () => {
  await sample(0.25, 0, 100);
  await sample(0.75, 20, 100);
  await sample(1.25, 20, 100); // Brackets the 1:00 boundary at 20%.
  await sample(2, 30, 100);
  await sample(3, 40, 100);
  await sample(4, 50, 100);
  await sample(4.75, 70, 100);
  await sample(5.25, 70, 100); // Brackets the 5:00 boundary at 70%.
  await sample(5.5, 80, 100); // Last reading below full.
  await sample(6, 100, 100);
  await sample(40, 100, 100);
  for (let hour = 1; hour <= 4; hour += 1) {
    await usage(hour, "codex-interior-fixture", 1);
  }
  await env.DB.prepare(`INSERT INTO model_rates
    (provider, model, effective_from, source, input_per_mtok, output_per_mtok, updated_at)
    VALUES ('openai', 'codex-interior-fixture', ?, 'manual', 2, 0, ?)`)
    .bind(at(0), at(0))
    .run();

  const response = await app.request(
    "https://bilan.example/api/v1/quotas/weekly-value?source=codex",
    {},
    env,
  );
  expect(await response.json()).toMatchObject({
    series: [
      {
        cycles: [
          {
            used_percent: 100,
            observed_usd: 8,
            implied_weekly_usd: 16,
            projection_basis_started_at: at(1),
            projection_basis_ended_at: at(5),
            projection_basis_percent: 50,
            projection_source: "hourly_interior",
            projection_complete: false,
            priced_ratio: 1,
            status: "ok",
            top_models: [{ model: "codex-interior-fixture", share: 1 }],
          },
        ],
      },
    ],
  });
});

it("ignores an anomalous full reading when freezing the pre-exhaustion basis", async () => {
  await sample(0, 0, 100);
  await sample(10, 50, 100);
  await sample(20, 100, 100, { anomaly: "future_clock_skew" });
  await sample(22.5, 60, 100);
  await sample(30, 100, 100);
  await sample(40, 100, 100);
  for (let hour = 1; hour <= 21; hour += 1) {
    await usage(hour, "codex-clock-fixture", 1);
  }
  await env.DB.prepare(`INSERT INTO model_rates
    (provider, model, effective_from, source, input_per_mtok, output_per_mtok, updated_at)
    VALUES ('openai', 'codex-clock-fixture', ?, 'manual', 2, 0, ?)`)
    .bind(at(0), at(0))
    .run();

  const response = await app.request(
    "https://bilan.example/api/v1/quotas/weekly-value?source=codex",
    {},
    env,
  );
  expect(await response.json()).toMatchObject({
    series: [
      {
        cycles: [
          {
            used_percent: 100,
            observed_usd: 18,
            implied_weekly_usd: 36,
            projection_basis_started_at: at(0),
            projection_basis_ended_at: at(10),
            projection_basis_percent: 50,
            projection_source: "hourly_interior",
            projection_complete: false,
            priced_ratio: 1,
            status: "ok",
            top_models: [{ model: "codex-clock-fixture", share: 1 }],
          },
        ],
      },
    ],
  });
});

it("does not project a Codex interval that starts already exhausted", async () => {
  await sample(0, 100, 100);
  await sample(10, 100, 100);
  await usage(1, "codex-already-exhausted-fixture", 1);

  const response = await app.request(
    "https://bilan.example/api/v1/quotas/weekly-value?source=codex",
    {},
    env,
  );
  expect(await response.json()).toMatchObject({
    series: [
      {
        cycles: [
          {
            used_percent: 0,
            observed_usd: null,
            implied_weekly_usd: null,
            projection_basis_started_at: null,
            projection_basis_ended_at: null,
            projection_basis_percent: null,
            projection_source: "unavailable",
            projection_complete: false,
            status: "insufficient_sample",
            priced_ratio: null,
            top_models: [],
          },
        ],
      },
    ],
  });
});

it("treats attributed auto-review usage as known zero without affecting weekly coverage or model share", async () => {
  await sample(0, 0, 10);
  await sample(4, 12, 10);
  await sample(12, 0, 30);
  await sample(18, 20, 30);
  for (const [time, units] of [
    [1, 30],
    [15, 30],
  ] as const) {
    await env.DB.prepare(`INSERT INTO usage_buckets
      (producer_id, source, account, actor_kind, model, bucket_start, unit_kind, unit_count,
       accounting_basis, updated_at)
      VALUES ('fixture', 'codex', ?, 'host', 'codex-auto-review', ?, 'request', ?, 'fixture-v1', ?)`)
      .bind(account, at(time), units, at(time))
      .run();
  }
  await usage(13, "gpt-5.1-codex", 4);
  await usage(14, "unknown-fixture", 1);

  const response = await app.request(
    "https://bilan.example/api/v1/quotas/weekly-value?source=codex",
    {},
    env,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    series: [
      {
        cycles: [
          {
            observed_usd: 0,
            priced_ratio: null,
            implied_weekly_usd: null,
            status: "incomplete_pricing",
            top_models: [],
            unpriced_models: [],
          },
          {
            observed_usd: 1.25,
            priced_ratio: 0.8,
            implied_weekly_usd: 6.25,
            status: "partial",
            top_models: [{ model: "gpt-5.1-codex", share: 1 }],
            unpriced_models: ["unknown-fixture"],
          },
        ],
      },
    ],
  });
});

it("values each reset-bounded interval independently and leaves schedule drift continuous", async () => {
  await sample(0.5, 0, 30);
  await sample(3.5, 6, 24); // Schedule drift, then a mid-cycle reset.
  await sample(5.5, 0, 24);
  await sample(8, 6, 24);
  await sample(25, 9, 39);
  await sample(27, 21, 39);
  await sample(32, 11, 39); // Partial refill without schedule change.
  await sample(34, 21, 39);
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
  await usage(26, "unpriced-fixture", 3);
  await usage(30, "gpt-5.1-codex", 50); // Inside the partial refill gap.
  await usage(32, "gpt-5.1-codex", 4);
  await usage(33, "unpriced-fixture", 1);

  const response = await app.request(
    "https://bilan.example/api/v1/quotas/weekly-value?source=codex&weeks=1",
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
        account: "ChatGPT#1",
        cycles: [
          {
            started_at: at(0.5),
            ended_at: at(3.5),
            started_by_reset: null,
            in_progress: false,
            used_percent: 6,
            status: "insufficient_sample",
            observed_usd: 1.25,
            implied_weekly_usd: null,
            priced_ratio: 4 / 6,
            unpriced_models: ["unknown-fixture"],
          },
          {
            started_at: at(5.5),
            ended_at: at(8),
            started_by_reset: { kind: "mid_cycle_reset", reset_scope: "full" },
            in_progress: false,
            used_percent: 6,
            status: "insufficient_sample",
            observed_usd: 1.25,
            implied_weekly_usd: null,
            priced_ratio: 1,
            unpriced_models: [],
          },
          {
            started_at: at(25),
            ended_at: at(27),
            started_by_reset: { kind: "scheduled_reset", reset_scope: null },
            in_progress: false,
            used_percent: 12,
            status: "incomplete_pricing",
            observed_usd: 1.25,
            priced_ratio: 0.7,
            implied_weekly_usd: null,
          },
          {
            started_at: at(32),
            ended_at: at(34),
            started_by_reset: { kind: "mid_cycle_reset", reset_scope: "partial" },
            in_progress: false,
            used_percent: 10,
            status: "partial",
            observed_usd: 1.25,
            implied_weekly_usd: 12.5,
            priced_ratio: 0.8,
            unpriced_models: ["unpriced-fixture"],
            top_models: [{ model: "gpt-5.1-codex", share: 1 }],
          },
          {
            started_at: at(40),
            ended_at: at(42),
            started_by_reset: { kind: "scheduled_reset", reset_scope: null },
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
    "https://bilan.example/api/v1/quotas/weekly-value?source=agy&weeks=1",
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

it("prices an observed single-hour segment once, keeping incomplete rows separate and ranking models by USD", async () => {
  await sample(10 + 10 / 60, 5, 100);
  await sample(10 + 50 / 60, 20, 100);
  const stamp = at(10);
  const fixtures = [
    ["machine-a", "gpt-5.1-codex", 1000, 1_000_000, 1000, "fixture-v1"],
    ["machine-b", "gpt-5.1-codex", 1, null, 0, "fixture-v1"],
    ["machine-c", "gpt-5.1-codex", 1, null, 0, "fixture-v2"],
    ["machine-d", "gpt-5.1-codex", 1, 1_000_000, 1, "fixture-v1"],
    ["machine-e", "gpt-5", 1, 3_000_000, 1, "fixture-v1"],
  ] as const;
  await env.DB.batch(
    fixtures.map(([actor, model, units, tokens, counted, basis]) =>
      env.DB.prepare(`INSERT INTO usage_buckets
      (producer_id, source, account, actor_id, actor_kind, model, bucket_start, unit_kind,
      unit_count, input_tokens, input_counted, cached_tokens, cached_counted, output_tokens,
      output_counted, accounting_basis, updated_at)
      VALUES ('fixture', 'codex', ?, ?, 'machine', ?, ?, 'request', ?, ?, ?, 0, ?, 0, ?, ?, ?)`).bind(
        account,
        actor,
        model,
        stamp,
        units,
        tokens,
        counted,
        units,
        units,
        basis,
        stamp,
      ),
    ),
  );
  const response = await app.request(
    "https://bilan.example/api/v1/quotas/weekly-value?source=codex",
    {},
    env,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    series: [
      {
        account: "ChatGPT#1",
        cycles: [
          {
            status: "partial",
            used_percent: 15,
            observed_usd: 6.25,
            priced_ratio: 1002 / 1004,
            top_models: [
              { model: "gpt-5", share: 0.6 },
              { model: "gpt-5.1-codex", share: 0.4 },
            ],
          },
        ],
      },
    ],
  });
});

it("uses the latest effective manual rate, lets earlier non-manual rates stand, and breaks earliest ties by priority", async () => {
  await sample(0, 2, 100);
  await sample(10, 20, 100);
  for (const time of [1, 4, 8]) {
    await usage(time, "gpt-rate-fixture", 1);
  }
  await env.DB.batch(
    [
      [2, "seed", 1],
      [2, "models.dev", 2],
      [2, "manual", 3],
      [3, "models.dev", 4],
      [6, "manual", 5],
      [7, "models.dev", 6],
    ].map(([hour, source, rate]) =>
      env.DB.prepare(`INSERT INTO model_rates
    (provider, model, effective_from, source, input_per_mtok, output_per_mtok, updated_at)
    VALUES ('openai', 'gpt-rate-fixture', ?, ?, ?, 0, ?)`).bind(
        at(Number(hour)),
        source,
        rate,
        at(0),
      ),
    ),
  );
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO model_rates (provider, model, effective_from, source, input_per_mtok, output_per_mtok, updated_at)
      VALUES ('openai', 'gpt-rate-late-fixture', ?, 'seed', 7, 0, ?),
             ('openai', 'gpt-rate-late-fixture', ?, 'manual', 100, 0, ?)`).bind(
      at(2),
      at(0),
      at(6),
      at(0),
    ),
  ]);
  await usage(4, "gpt-rate-late-fixture", 1);
  const response = await app.request(
    "https://bilan.example/api/v1/quotas/weekly-value?source=codex",
    {},
    env,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    series: [
      {
        cycles: [
          {
            status: "ok",
            observed_usd: 18,
          },
        ],
      },
    ],
  });
});

it("excludes a zero-delta aligned hour, a single-sample cycle, and a same-hour reset-gap intersection", async () => {
  await sample(0, 5, 1);
  await sample(0.5, 5, 1);
  await sample(1.1, 0, 2); // One sample in this cycle.
  await sample(2.1, 5, 3);
  await sample(2.8, 25, 3); // Positive same-hour consumption, but the preceding reset gap intersects it.
  await sample(3.1, 0, 4);
  await sample(4, 0, 100);
  await sample(4.5, 0, 100);
  for (const hour of [0, 1, 2, 3, 4]) {
    await usage(hour, "gpt-5.1-codex", 1);
  }
  const response = await app.request(
    "https://bilan.example/api/v1/quotas/weekly-value?source=codex",
    {},
    env,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    series: [
      {
        cycles: [
          { used_percent: 0, observed_usd: null },
          { used_percent: 0, observed_usd: null },
          { used_percent: 20, observed_usd: null, status: "incomplete_pricing" },
          { used_percent: 0, observed_usd: null },
          { used_percent: 0, observed_usd: null },
        ],
      },
    ],
  });
});
