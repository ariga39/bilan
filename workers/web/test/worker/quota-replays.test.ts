import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";

import { app } from "../../src/worker/app";
import { clearDatabase, seedQuotaObservation } from "./seed";

const HOUR = 3_600_000;
const base = Math.floor(Date.now() / HOUR) * HOUR - 3 * HOUR;
const at = (seconds: number) => new Date(base + seconds * 1000).toISOString();
const deadline = at(7 * 24 * 3600);
const get = (path: string) => app.request(`https://bilan.example/api/v1/quotas/${path}`, {}, env);

beforeEach(clearDatabase);

it("keeps the last live AGY snapshot when later callbacks only carry expired deadlines", async () => {
  await weeklySample("live", 0, 1);
  await weeklySample("expired", 3600, 74, { reset: at(-86_400) });
  const response = await app.request("https://bilan.example/api/v1/quotas", {}, env);
  expect(await response.json()).toMatchObject({
    subjects: [
      {
        latest_valid: { sampled_at: at(0), windows: [{ remaining_percent: 1 }] },
        latest_attempt: { sampled_at: at(3600) },
      },
    ],
  });
});

it("keeps one AGY week when an idle session repeats yesterday's near-full snapshot", async () => {
  await weeklySample("early", -86_400, 98);
  await weeklySample("current", 0, 42);
  await weeklySample("idle", 60, 98);
  await weeklySample("slightly-higher", 90, 42.04);
  await weeklySample("active", 120, 39);

  expect(await (await get("resets")).json()).toMatchObject({ resets: [] });
  expect(await (await get("history?source=agy&range=7d&window=7d")).json()).toMatchObject({
    resets: [],
  });
  expect(await (await get("weekly-value?source=agy&weeks=1")).json()).toMatchObject({
    series: [{ cycles: [{ started_at: at(-86_400), ended_at: at(120), used_percent: 59 }] }],
  });
});

it("keeps one weekly reset when a callback briefly repeats the pre-reset balance", async () => {
  await weeklySample("before", 0, 2);
  await weeklySample("reset", 3600, 100);
  await weeklySample("steady", 7200, 100);
  await weeklySample("stale", 7430, 2);
  await weeklySample("back", 7434, 100);
  await weeklySample("active", 8000, 99);

  const resets = [{ detected_at: at(3600), kind: "mid_cycle_reset" }];
  expect(await (await get("resets")).json()).toMatchObject({ resets });
  expect(await (await get("history?source=agy&range=7d&window=7d")).json()).toMatchObject({
    resets,
  });
  expect(await (await get("weekly-value?source=agy&weeks=1")).json()).toMatchObject({
    series: [{ cycles: [{}, { started_at: at(3600), ended_at: at(8000), used_percent: 1 }] }],
  });
});

async function weeklySample(
  sampleId: string,
  seconds: number,
  remaining: number | null,
  options: {
    account?: string;
    bucket?: string;
    slot?: string;
    reset?: string;
  } = {},
) {
  await seedQuotaObservation({
    source: "agy",
    account: options.account ?? "agy-account-1",
    sampleId,
    sampledAt: at(seconds),
    windows: [
      {
        bucketId: options.bucket ?? "Gemini Models",
        slot: options.slot ?? "gemini-weekly",
        remainingPercent: remaining,
        usedPercent: remaining === null ? null : 100 - remaining,
        resetsAt: options.reset ?? deadline,
        windowDurationMins:
          options.slot === undefined || options.slot === "gemini-weekly" ? 10_080 : null,
      },
    ],
  });
}

/**
 * Production pattern under one weekly deadline: an older exact remaining value,
 * then low/high alternation seconds apart, including repeated identical highs,
 * then normal decreasing readings.
 */
async function seedSnapshotReplay(account: string, bucket: string) {
  await weeklySample(`${account}-0`, 0, 72, { account, bucket });
  await weeklySample(`${account}-1`, 600, 48, { account, bucket });
  await weeklySample(`${account}-2`, 2640, 72, { account, bucket });
  await weeklySample(`${account}-3`, 2650, 72, { account, bucket });
  await weeklySample(`${account}-4`, 2660, 48, { account, bucket });
  await weeklySample(`${account}-5`, 2670, 72, { account, bucket });
  await weeklySample(`${account}-6`, 2680, 48, { account, bucket });
  await weeklySample(`${account}-7`, 3600, 46, { account, bucket });
  await weeklySample(`${account}-8`, 7200, 44, { account, bucket });
}

/** A sustained increase below the near-full threshold. */
async function seedSustainedIncrease(account: string, bucket: string) {
  await weeklySample(`${account}-0`, 0, 72, { account, bucket });
  await weeklySample(`${account}-1`, 600, 48, { account, bucket });
  await weeklySample(`${account}-2`, 2640, 72, { account, bucket });
  await weeklySample(`${account}-3`, 3840, 69, { account, bucket });
  await weeklySample(`${account}-4`, 7200, 44, { account, bucket });
}

it("keeps the upgrade reset without splitting the new week on old deadline snapshots", async () => {
  const old = { reset: at(24 * 3600) };
  await weeklySample("before", -36_000, 1, old);
  await weeklySample("upgrade", -35_940, 100, { reset: at(7 * 24 * 3600 - 360) });
  await weeklySample("current", 0, 88);
  await weeklySample("old", 60, 74, old);
  await weeklySample("old-repeat", 65, 74, old);
  await weeklySample("current-1", 80, 87);
  await weeklySample("old-again", 1500, 74, old);
  await weeklySample("current-2", 1520, 86);

  const resets = [{ detected_at: at(-35_940), reset_scope: "full" }];
  expect(await (await get("resets")).json()).toMatchObject({ resets });
  const history = await get("history?source=agy&range=7d&window=7d");
  const body = await history.json<{ series: Array<{ points: Array<{ sampled_at: string }> }> }>();
  expect(body).toMatchObject({ resets });
  for (const time of [60, 65, 1500]) {
    expect(body.series[0]?.points.map((point) => point.sampled_at)).not.toContain(at(time));
  }
  const weekly = await get("weekly-value?source=agy&weeks=1");
  expect(await weekly.json()).toMatchObject({
    series: [{ cycles: [{}, { started_at: at(-35_940), used_percent: 14 }] }],
  });
});

it("recognizes a near-full reset above the pre-dip balance even after an old deadline reappears", async () => {
  const old = { reset: at(24 * 3600) };
  await weeklySample("before", 0, 1, old);
  await weeklySample("upgrade", 60, 100);
  await weeklySample("current", 600, 80);
  await weeklySample("earlier", 660, 70, old);
  await weeklySample("refilled", 720, 95);

  expect(await (await get("resets")).json()).toMatchObject({
    resets: [
      { window_start: at(660), detected_at: at(720), reset_scope: "full" },
      { detected_at: at(60), reset_scope: "full" },
    ],
  });
});

it("keeps only canonical weekly resets in the default and mid-cycle reset logs", async () => {
  await seedSnapshotReplay("agy-stale", "Gemini Models");
  await seedSustainedIncrease("agy-partial", "Claude and GPT models");
  await weeklySample("before", 600, 80, { account: "agy-reset" });
  await weeklySample("below", 1200, 94.99, { account: "agy-reset" });
  await weeklySample("near-full", 2640, 100, { account: "agy-reset" });
  await seedQuotaObservation({
    source: "agy",
    account: "agy-short",
    sampleId: "short-0",
    sampledAt: at(600),
    windows: [
      {
        bucketId: "Gemini Models",
        slot: "five-hour",
        remainingPercent: 20,
        usedPercent: 80,
        resetsAt: at(5 * 3600),
        windowDurationMins: 300,
      },
    ],
  });
  await seedQuotaObservation({
    source: "agy",
    account: "agy-short",
    sampleId: "short-1",
    sampledAt: at(660),
    windows: [
      {
        bucketId: "Gemini Models",
        slot: "five-hour",
        remainingPercent: 60,
        usedPercent: 40,
        resetsAt: at(5 * 3600),
        windowDurationMins: 300,
      },
    ],
  });

  const all = await get("resets");
  expect(all.status).toBe(200);
  expect(await all.json()).toMatchObject({
    resets: [
      {
        bucket_id: "Gemini Models",
        slot: "gemini-weekly",
        kind: "mid_cycle_reset",
        reset_scope: "full",
        window_start: at(1200),
        detected_at: at(2640),
      },
    ],
  });

  const midCycle = await get("resets?midCycleOnly=true");
  expect(midCycle.status).toBe(200);
  expect(await midCycle.json()).toMatchObject({
    resets: [
      {
        bucket_id: "Gemini Models",
        kind: "mid_cycle_reset",
        detected_at: at(2640),
      },
    ],
  });

  const short = await get("resets?window=5h&midCycleOnly=true");
  expect(short.status).toBe(200);
  expect(await short.json()).toMatchObject({
    resets: [{ bucket_id: "Gemini Models", slot: "five-hour", detected_at: at(660) }],
  });
});

it("keeps a retired account's weekly event in a longer reset range", async () => {
  const oldBase = Math.floor((Date.now() - 20 * 24 * HOUR) / HOUR) * HOUR;
  const oldAt = (seconds: number) => new Date(oldBase + seconds * 1000).toISOString();
  const oldDeadline = oldAt(7 * 24 * 3600);
  for (const [index, seconds, remaining] of [
    [0, 0, 72],
    [1, 600, 48],
    [2, 2640, 99],
    [3, 3840, 96],
  ] as const) {
    await seedQuotaObservation({
      source: "agy",
      account: "agy-retired",
      sampleId: `retired-${index}`,
      sampledAt: oldAt(seconds),
      windows: [
        {
          bucketId: "Gemini Models",
          slot: "gemini-weekly",
          remainingPercent: remaining,
          usedPercent: 100 - remaining,
          resetsAt: oldDeadline,
          windowDurationMins: 10_080,
        },
      ],
    });
  }

  expect(await (await get("resets?range=7d")).json()).toMatchObject({ resets: [] });
  expect(await (await get("resets?range=30d")).json()).toMatchObject({
    resets: [
      {
        account: "Google#1",
        bucket_id: "Gemini Models",
        kind: "mid_cycle_reset",
        detected_at: oldAt(2640),
      },
    ],
  });
});

it("retains a missing weekly reading between a replay and its confirmation", async () => {
  await weeklySample("early", 0, 99);
  await weeklySample("baseline", 60, 40);
  await weeklySample("replay", 120, 99);
  await weeklySample("missing", 180, null);
  await weeklySample("confirmed", 240, 39);

  expect(await (await get("history?source=agy&range=7d&window=7d")).json()).toMatchObject({
    resets: [],
    series: [
      {
        points: expect.arrayContaining([
          expect.objectContaining({
            sampled_at: at(180),
            remaining_percent: null,
            used_percent: null,
          }),
        ]),
      },
    ],
  });
});

it("drops snapshot-replay highs from weekly history markers and segmentation", async () => {
  await seedSnapshotReplay("agy-stale", "Gemini Models");

  const response = await get("history?source=agy&range=7d&window=7d");
  expect(response.status).toBe(200);
  const body = await response.json<{
    series: Array<{ points: Array<{ sampled_at: string; reset_before: boolean }> }>;
    resets: Array<unknown>;
  }>();
  expect(body.resets).toEqual([]);
  expect(body.series).toHaveLength(1);
  expect(body.series[0]?.points.every((point) => point.reset_before === false)).toBe(true);
  expect(body.series[0]?.points.map((point) => point.sampled_at)).not.toEqual(
    expect.arrayContaining([at(2640), at(2650), at(2670)]),
  );
});

it("keeps delayed partial spikes out of hourly points across expired and current deadlines", async () => {
  await weeklySample("start", 0, 82);
  await weeklySample("baseline", 3400, 51);
  await weeklySample("expired", 3598, 76, { reset: at(-3600) });
  await weeklySample("delayed", 3599, 71);
  await weeklySample("back", 3680, 51);
  await weeklySample("low", 6960, 48);
  await weeklySample("other-high", 7199, 68);
  await weeklySample("continued", 7230, 47);

  expect(await (await get("history?source=agy&range=7d&window=7d")).json()).toMatchObject({
    resets: [],
    series: [
      {
        points: [82, 51, 48, 47].map((remaining_percent) => ({
          remaining_percent,
          reset_before: false,
        })),
      },
    ],
  });
  expect(await (await get("weekly-value?source=agy&weeks=1")).json()).toMatchObject({
    series: [{ cycles: [{ started_at: at(0), ended_at: at(7230), used_percent: 35 }] }],
  });
});

it("retains sustained partial increases without weekly reset markers or gaps", async () => {
  await seedSustainedIncrease("agy-partial", "Gemini Models");

  const response = await get("history?source=agy&range=7d&window=7d");
  expect(response.status).toBe(200);
  const body = await response.json<{
    series: Array<{ points: Array<{ sampled_at: string; reset_before: boolean }> }>;
    resets: Array<{ kind: string; detected_at: string; window_start: string }>;
  }>();
  expect(body.resets).toEqual([]);
  expect(body.series[0]?.points).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ sampled_at: at(2640), reset_before: false }),
    ]),
  );
});

it("keeps a scheduled reset that lands on a previously seen percentage", async () => {
  const account = "agy-scheduled";
  const reset = at(1200);
  await weeklySample(`${account}-0`, 0, 72, { account, reset });
  await weeklySample(`${account}-1`, 600, 48, { account, reset });
  await weeklySample(`${account}-2`, 1300, 72, { account, reset });
  await weeklySample(`${account}-3`, 1310, 48, { account, reset });

  const history = await get("history?source=agy&range=7d&window=7d");
  expect(history.status).toBe(200);
  const historyBody = await history.json<{
    series: Array<{ points: Array<{ sampled_at: string; reset_before: boolean }> }>;
    resets: Array<{ kind: string; window_start: string; detected_at: string }>;
  }>();
  expect(historyBody.resets).toMatchObject([
    { kind: "scheduled_reset", window_start: at(600), detected_at: at(1300) },
  ]);
  expect(historyBody.series[0]?.points).toEqual(
    expect.arrayContaining([expect.objectContaining({ sampled_at: at(1300), reset_before: true })]),
  );

  const log = await get("resets");
  expect(log.status).toBe(200);
  expect(await log.json()).toMatchObject({
    resets: [{ kind: "scheduled_reset", window_start: at(600), detected_at: at(1300) }],
  });

  const weekly = await get("weekly-value?source=agy&weeks=1");
  expect(weekly.status).toBe(200);
  const weeklyBody = await weekly.json<{
    series: Array<{
      cycles: Array<{
        started_at: string;
        started_by_reset: { kind: string; reset_scope: string | null } | null;
      }>;
    }>;
  }>();
  expect(weeklyBody.series[0]?.cycles).toHaveLength(2);
  expect(weeklyBody.series[0]?.cycles[1]).toMatchObject({
    started_at: at(1300),
    started_by_reset: { kind: "scheduled_reset", reset_scope: null },
  });
});

it("keeps weekly valuation continuous across replays and sustained partial increases", async () => {
  await seedSnapshotReplay("agy-stale", "Gemini Models");
  await seedSustainedIncrease("agy-partial", "Claude and GPT models");

  const response = await get("weekly-value?source=agy&weeks=1");
  expect(response.status).toBe(200);
  const body = await response.json<{
    series: Array<{
      bucket_id: string;
      cycles: Array<{
        started_at: string;
        ended_at: string;
        used_percent: number;
        started_by_reset: { kind: string; reset_scope: string | null } | null;
      }>;
    }>;
  }>();
  const stale = body.series.find((series) => series.bucket_id === "Gemini Models");
  const partial = body.series.find((series) => series.bucket_id === "Claude and GPT models");
  expect(stale?.cycles).toHaveLength(1);
  expect(stale?.cycles[0]).toMatchObject({
    started_at: at(0),
    ended_at: at(7200),
    used_percent: 28,
    started_by_reset: null,
  });
  expect(partial?.cycles).toMatchObject([
    { started_at: at(0), ended_at: at(7200), used_percent: 28, started_by_reset: null },
  ]);
});
