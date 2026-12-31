import type {
  QuotaHistoryInput,
  QuotaHistoryResponse,
  QuotaHistoryWindow,
  QuotaResetsInput,
  WeeklyQuotaInterval,
  WeeklyQuotaInput,
} from "@bilan/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildEmptyHistory,
  buildPopulatedHistory,
  buildPopulatedOverview,
  buildPopulatedRange,
  FIXED_NOW,
  FIXTURE_MONTH,
} from "@/stories/fixtures";
import type { DashboardDataSource, UsageInput, UsageRangeInput } from "../../src/query/dashboard";
import { routeTree } from "../../src/routeTree.gen";

type FixtureDataSource = Omit<
  DashboardDataSource,
  "activity" | "quotaHistory" | "quotaResets" | "weeklyQuota"
> &
  Partial<Pick<DashboardDataSource, "quotaHistory" | "quotaResets" | "weeklyQuota">>;

interface PendingUsageRange {
  resolve?: (value: ReturnType<typeof buildPopulatedRange>) => void;
}

function createRouterFor(
  dataSource: FixtureDataSource,
  view: "overview" | "usage" | "/quotas/google/7d" | "/quotas/opencode" | "/quotas/resets",
  initialSearch = "tz=UTC",
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  });
  const router = createRouter({
    routeTree,
    context: {
      queryClient,
      dataSource: {
        activity: async () => {
          throw Error("Unexpected activity request");
        },
        quotaHistory: async () => ({
          generated_at: FIXED_NOW,
          series: [],
          resets: [],
          available_windows: [],
        }),
        weeklyQuota: async () => ({ generated_at: FIXED_NOW, series: [] }),
        quotaResets: async () => ({ generated_at: FIXED_NOW, resets: [] }),
        ...dataSource,
      },
    },
    history: createMemoryHistory({
      initialEntries: [
        `${view === "usage" ? "/usage" : view === "overview" ? "/" : view}?${initialSearch}`,
      ],
    }),
  });
  return { queryClient, router };
}

function rendered(router: ReturnType<typeof createRouterFor>["router"], queryClient: QueryClient) {
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(FIXED_NOW));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("shipped dashboard route", () => {
  it("keeps navigation available and recovers after an initial overview failure", async () => {
    let overviewCalls = 0;
    const overview = buildPopulatedOverview("UTC", FIXTURE_MONTH);
    const dataSource: FixtureDataSource = {
      overview: async () => {
        overviewCalls += 1;
        if (overviewCalls === 1) {
          throw new Error("first load failed");
        }
        return overview;
      },

      range: async (input: UsageRangeInput) => buildPopulatedRange(input.timezone, input.window),
      history: async (provider) => buildPopulatedHistory(provider),
    };
    const { router, queryClient } = createRouterFor(dataSource, "overview");
    rendered(router, queryClient);

    expect(await screen.findByText("Dashboard data could not be loaded.")).toBeTruthy();
    expect(screen.getByText("first load failed")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Overview" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Usage" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(overviewCalls).toBeGreaterThan(1);
    });
    expect(
      (await screen.findAllByText("OpenCode Go", {}, { timeout: 3000 })).length,
    ).toBeGreaterThan(0);
    expect(overviewCalls).toBeGreaterThan(1);
    expect(screen.queryByText("Dashboard data could not be loaded.")).toBeNull();
  });

  it("keeps navigation available when rolling usage fails", async () => {
    const overview = buildPopulatedOverview("UTC", FIXTURE_MONTH);
    const dataSource: FixtureDataSource = {
      overview: async () => overview,

      range: async () => {
        throw new Error("rolling unavailable");
      },
      history: async (provider) => buildPopulatedHistory(provider),
    };
    const { router, queryClient } = createRouterFor(dataSource, "usage");
    rendered(router, queryClient);

    expect(await screen.findByText("Token usage")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(await screen.findByText("Rolling usage could not be loaded.")).toBeTruthy();
    expect(screen.queryByText("Dashboard data could not be loaded.")).toBeNull();
    expect(screen.getByRole("link", { name: "Overview" })).toBeTruthy();
  });

  it("switches rolling intervals through path navigation and updates the breakdown", async () => {
    const rangeCalls: Array<UsageRangeInput> = [];
    const dataSource: FixtureDataSource = {
      overview: async (input) => buildPopulatedOverview(input.timezone, input.month),

      range: async (input) => {
        rangeCalls.push(input);
        return buildPopulatedRange(input.timezone, input.window);
      },
      history: async (provider) => buildPopulatedHistory(provider),
    };
    const { router, queryClient } = createRouterFor(dataSource, "usage");
    rendered(router, queryClient);

    expect(await screen.findByText("Rolling usage")).toBeTruthy();
    expect(screen.getByRole("button", { name: "24h" }).getAttribute("aria-pressed")).toBe("true");
    expect(rangeCalls.map((call) => call.window)).toContain("24h");

    fireEvent.click(screen.getByRole("button", { name: "7d" }));

    await waitFor(() => {
      expect(rangeCalls.map((call) => call.window)).toContain("7d");
    });
    expect(router.state.location.pathname).toBe("/usage/7d");
    expect(router.state.location.search).toEqual({ tz: "UTC" });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "7d" }).getAttribute("aria-pressed")).toBe("true");
    });
    expect(await screen.findByText("Rolling breakdown · 7d")).toBeTruthy();
  });

  it("keeps the usage page mounted without flashing a loader while switching timezone", async () => {
    const nextRange: PendingUsageRange = {};
    const dataSource: FixtureDataSource = {
      overview: async (input) => buildPopulatedOverview(input.timezone, input.month),
      range: (input) => {
        if (input.timezone === "Asia/Shanghai") {
          return new Promise((resolve) => {
            nextRange.resolve = resolve;
          });
        }
        return Promise.resolve(buildPopulatedRange(input.timezone, input.window));
      },
      history: async (provider) => buildPopulatedHistory(provider),
    };
    const { router, queryClient } = createRouterFor(dataSource, "usage");
    rendered(router, queryClient);

    expect(await screen.findByText("Rolling usage")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Timezone"), { target: { value: "Asia/Shanghai" } });

    await waitFor(() => {
      expect(nextRange.resolve).toBeDefined();
    });
    expect(screen.queryByText("Loading usage…")).toBeNull();
    expect(screen.getByText("Rolling usage")).toBeTruthy();
    expect(screen.getByText("Rolling breakdown · 24h")).toBeTruthy();

    nextRange.resolve?.(buildPopulatedRange("Asia/Shanghai", "24h"));
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLSelectElement>("Timezone").value).toBe("Asia/Shanghai");
    });
  });

  it("redirects legacy month links to the rolling window", async () => {
    const dataSource: FixtureDataSource = {
      overview: async (input) => buildPopulatedOverview(input.timezone, input.month),

      range: async (input) => buildPopulatedRange(input.timezone, input.window),
      history: async (provider) => buildPopulatedHistory(provider),
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    });
    const router = createRouter({
      routeTree,
      context: {
        queryClient,
        dataSource: {
          activity: async () => {
            throw Error("Unexpected activity request");
          },
          quotaHistory: async () => ({
            generated_at: FIXED_NOW,
            series: [],
            resets: [],
            available_windows: [],
          }),
          weeklyQuota: async () => ({ generated_at: FIXED_NOW, series: [] }),
          quotaResets: async () => ({ generated_at: FIXED_NOW, resets: [] }),
          ...dataSource,
        },
      },
      history: createMemoryHistory({
        initialEntries: [`/?view=usage&tz=UTC&month=${FIXTURE_MONTH}`],
      }),
    });
    rendered(router, queryClient);

    expect(await screen.findByText("Rolling breakdown · 24h")).toBeTruthy();
    expect(router.state.location.pathname).toBe("/usage/24h");
    expect(router.state.location.search).toEqual({ tz: "UTC" });
    expect(screen.queryByLabelText("Month")).toBeNull();
  });

  it("loads each route's own data without starting the other route's queries", async () => {
    let rangeCalls = 0;
    let historyCalls = 0;
    const dataSource: FixtureDataSource = {
      overview: async (input) => buildPopulatedOverview(input.timezone, input.month),

      range: async (input) => {
        rangeCalls += 1;
        return buildPopulatedRange(input.timezone, input.window);
      },
      history: async (provider) => {
        historyCalls += 1;
        return buildPopulatedHistory(provider);
      },
    };

    const overviewRouter = createRouterFor(dataSource, "overview");
    rendered(overviewRouter.router, overviewRouter.queryClient);
    expect(await screen.findByText("Balance history (30d)")).toBeTruthy();
    expect(rangeCalls).toBe(0);

    expect(historyCalls).toBeGreaterThan(0);
    cleanup();

    const historyAfterOverview = historyCalls;
    const usageRouter = createRouterFor(dataSource, "usage");
    rendered(usageRouter.router, usageRouter.queryClient);
    expect(await screen.findByText("Token usage")).toBeTruthy();
    expect(rangeCalls).toBeGreaterThan(0);

    expect(historyCalls).toBe(historyAfterOverview);
  });

  it("keeps Refresh disabled while balance history loads on the overview", async () => {
    const resolvers: Array<() => void> = [];
    const dataSource: FixtureDataSource = {
      overview: async (input) => buildPopulatedOverview(input.timezone, input.month),

      range: async (input) => buildPopulatedRange(input.timezone, input.window),
      history: (provider) =>
        new Promise((resolve) => {
          resolvers.push(() => {
            resolve(buildPopulatedHistory(provider));
          });
        }),
    };
    const { router, queryClient } = createRouterFor(dataSource, "overview");
    rendered(router, queryClient);

    expect(await screen.findByText("Balance history (30d)")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Refresh" }).disabled).toBe(
        true,
      );
    });

    for (const resolve of resolvers) {
      resolve();
    }
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Refresh" }).disabled).toBe(
        false,
      );
    });
  });

  it("keeps cached overview and histories while surfacing a failed refresh", async () => {
    const overview = buildPopulatedOverview("UTC", FIXTURE_MONTH);
    let overviewCalls = 0;
    const loadedHistory = new Set<string>();
    const dataSource: FixtureDataSource = {
      overview: async () => {
        overviewCalls += 1;
        if (overviewCalls === 1) {
          return overview;
        }
        throw new Error("overview refresh failed");
      },

      range: async (input: UsageRangeInput) => buildPopulatedRange(input.timezone, input.window),
      history: async (provider) => {
        if (!loadedHistory.has(provider)) {
          loadedHistory.add(provider);
          return buildPopulatedHistory(provider);
        }
        throw new Error("history refresh failed");
      },
    };
    const { router, queryClient } = createRouterFor(dataSource, "overview");
    rendered(router, queryClient);

    expect(
      (await screen.findAllByText("OpenCode Go", {}, { timeout: 3000 })).length,
    ).toBeGreaterThan(0);
    expect((await screen.findAllByText("OpenRouter")).length).toBeGreaterThan(0);
    expect(await screen.findByText("Balance history (30d)")).toBeTruthy();

    await queryClient.refetchQueries({ queryKey: ["overview"] }).catch(() => undefined);
    await queryClient.refetchQueries({ queryKey: ["balance-history"] }).catch(() => undefined);

    expect(await screen.findByText("Overview refresh failed. Showing cached data.")).toBeTruthy();
    expect(
      await screen.findByText("Balance history refresh failed. Showing cached history."),
    ).toBeTruthy();
    expect(screen.getAllByText("OpenCode Go").length).toBeGreaterThan(0);
    expect(screen.getAllByText("OpenRouter").length).toBeGreaterThan(0);
  });

  it("shows empty balance and history states without inventing data", async () => {
    const dataSource: FixtureDataSource = {
      overview: async () => ({
        ...buildPopulatedOverview("UTC", FIXTURE_MONTH),
        balances: [],
      }),

      range: async (input) => buildPopulatedRange(input.timezone, input.window),
      history: async (provider) => buildEmptyHistory(provider),
    };
    const { router, queryClient } = createRouterFor(dataSource, "overview");
    rendered(router, queryClient);

    expect(await screen.findByText("Not configured")).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByText("Balance history (30d)")).toBeNull();
    });
  });
});

it("opens Quotas from the dashboard and updates quota history with the selected range", async () => {
  const generated_at = FIXED_NOW;
  const subject = {
    source: "agy",
    account: "Google#1",
    bucket_id: "Gemini Models",
    slot: "weekly",
  } as const;
  const historyCalls: Array<QuotaHistoryInput> = [];
  const weeklyCalls: Array<WeeklyQuotaInput> = [];
  const dataSource = {
    overview: async (input: UsageInput) => buildPopulatedOverview(input.timezone, input.month),

    range: async (input: UsageRangeInput) => buildPopulatedRange(input.timezone, input.window),
    history: async () => buildEmptyHistory("openrouter"),
    quotaHistory: async (input: QuotaHistoryInput) => {
      historyCalls.push(input);
      return {
        generated_at,
        available_windows: [
          { account: "Google#1", source: "agy" as const, windows: ["7d", "5h"] as const },
        ].map((item) => ({ ...item, windows: [...item.windows] })),
        series: [
          {
            ...subject,
            slot: input.window === "7d" ? "weekly" : "five-hour",
            window_duration_mins: input.window === "7d" ? 10_080 : 300,
            points: [
              {
                sampled_at: FIXED_NOW,
                remaining_percent: 98,
                used_percent: 2,
                resets_at: null,
                status: "ok",
                reset_before: false,
              },
            ],
          },
        ],
        resets: [
          {
            ...subject,
            slot: input.window === "7d" ? "weekly" : "five-hour",
            kind: "scheduled_reset" as const,
            reset_scope: null,
            window_start: FIXED_NOW,
            detected_at: FIXED_NOW,
            before_remaining_percent: 14,
            after_remaining_percent: 90,
            before_resets_at: null,
            after_resets_at: null,
          },
          {
            ...subject,
            slot: input.window === "7d" ? "weekly" : "five-hour",
            kind: "mid_cycle_reset" as const,
            reset_scope: "partial" as const,
            window_start: FIXED_NOW,
            detected_at: FIXED_NOW,
            before_remaining_percent: 70,
            after_remaining_percent: 98,
            before_resets_at: null,
            after_resets_at: null,
          },
        ],
      };
    },
    weeklyQuota: async (input: WeeklyQuotaInput) => {
      weeklyCalls.push(input);
      return {
        generated_at,
        series: [
          {
            ...subject,
            cycles: [16.72, 0.75, 0, null].map((observed_usd, index): WeeklyQuotaInterval => ({
              started_at: new Date(
                Date.parse(FIXED_NOW) - (3 - index) * 7 * 86_400_000,
              ).toISOString(),
              ended_at: new Date(
                Date.parse(FIXED_NOW) - (3 - index) * 7 * 86_400_000,
              ).toISOString(),
              latest_resets_at: null,
              in_progress: observed_usd === null,
              used_percent: 2,
              started_by_reset:
                index === 1 || index === 2
                  ? { kind: "mid_cycle_reset", reset_scope: index === 1 ? "full" : "partial" }
                  : null,
              observed_usd,
              implied_weekly_usd: observed_usd,
              projection_basis_started_at: null,
              projection_basis_ended_at: null,
              projection_basis_percent: 2,
              projection_source: "cycle",
              projection_complete: true,
              priced_ratio: null,
              top_models: [],
              unpriced_models: [],
              status:
                index === 0 ? "partial" : observed_usd === null ? "insufficient_sample" : "ok",
            })),
          },
        ],
      };
    },
  };
  const { router, queryClient } = createRouterFor(dataSource, "overview");
  rendered(router, queryClient);

  fireEvent.click(await screen.findByRole("link", { name: "Quotas" }));
  expect(await screen.findByRole("heading", { name: "Quota remaining history" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Quotas" }).getAttribute("aria-current")).toBe("page");
  expect(historyCalls).toEqual([{ source: "agy", range: "30d", window: "7d" }]);
  expect(weeklyCalls).toEqual([{ source: "agy", weeks: 12 }]);
  expect(screen.getByText("Scheduled")).toBeTruthy();
  expect(screen.getByText("Mid-cycle")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "5h" }));
  expect(
    await screen.findByRole("group", {
      name: "Google#1 · Gemini Models · 5h remaining quota chart",
    }),
  ).toBeTruthy();
  expect(historyCalls).toContainEqual({ source: "agy", range: "30d", window: "5h" });
  expect(screen.queryByText("Scheduled")).toBeNull();
  expect(screen.queryByText("Mid-cycle")).toBeNull();
  expect(screen.getByText("NA", { selector: "span" })).toBeTruthy();
  fireEvent.click(screen.getByText("Valuation intervals (4)"));
  const cycleRows = within(
    screen.getByRole("region", { name: "Google#1 · Gemini Models valuation intervals" }),
  ).getAllByRole("row");
  expect(within(cycleRows[2]!).getByText("Mid-cycle refill")).toBeTruthy();
  expect(within(cycleRows[3]!).getByText("Mid-cycle reset")).toBeTruthy();
  expect(cycleRows.slice(1).map((row) => within(row).getAllByRole("cell")[2]?.textContent)).toEqual(
    ["NA", "$0", "<$1", "$17"],
  );
  expect(cycleRows.slice(1).map((row) => within(row).getAllByRole("cell")[3]?.textContent)).toEqual(
    ["NA", "$0", "<$1", "≥$16 (partial)"],
  );
  fireEvent.click(
    within(screen.getByRole("group", { name: "Quota window" })).getByRole("button", { name: "7d" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "90d" }));
  await waitFor(() =>
    expect(historyCalls).toContainEqual({ source: "agy", range: "90d", window: "7d" }),
  );
  expect(historyCalls).not.toContainEqual({ source: "agy", range: "90d", window: "5h" });
  expect(router.state.location.pathname).toBe("/quotas/google/90d");
  expect(router.state.location.search).toEqual({ tz: "UTC" });
});

function scopedHistory(input: QuotaHistoryInput): QuotaHistoryResponse {
  const account =
    input.source === "agy"
      ? "Google#1"
      : input.source === "codex"
        ? "ChatGPT#1"
        : input.source === "opencode"
          ? "Go#2"
          : "Unknown#1";
  const identity = {
    source: input.source,
    account,
    bucket_id: `${account} ${input.range}`,
    slot: "weekly",
  };
  return {
    generated_at: FIXED_NOW,
    available_windows: [
      {
        source: input.source,
        account,
        windows: input.source === "opencode" ? ["7d", "rolling", "monthly"] : ["7d", "5h"],
      },
    ],
    series: [
      {
        ...identity,
        window_duration_mins: 10_080,
        points: [
          {
            sampled_at: FIXED_NOW,
            used_percent: 18,
            remaining_percent: 82,
            resets_at: null,
            status: "ok",
            reset_before: false,
          },
        ],
      },
    ],
    resets: [],
  };
}

function scopedSource() {
  return {
    overview: vi.fn(async () => buildPopulatedOverview("UTC", FIXTURE_MONTH)),
    range: vi.fn(async (input: UsageRangeInput) =>
      buildPopulatedRange(input.timezone, input.window),
    ),
    history: vi.fn(async () => buildEmptyHistory("openrouter")),
    quotaHistory: vi.fn(async (input: QuotaHistoryInput) => scopedHistory(input)),
    weeklyQuota: vi.fn(async (_input: WeeklyQuotaInput) => ({
      generated_at: FIXED_NOW,
      series: [],
    })),
    quotaResets: vi.fn(async (_input: QuotaResetsInput) => ({
      generated_at: FIXED_NOW,
      resets: [],
    })),
  };
}

it("opens OpenCode Go without loading monthly overview, weekly valuation, or other quota platforms", async () => {
  const source = scopedSource();
  const { router, queryClient } = createRouterFor(source, "/quotas/opencode", "tz=UTC");
  rendered(router, queryClient);

  expect(await screen.findByRole("heading", { name: "Go#2" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Implied weekly value" })).toBeNull();
  expect(source.quotaHistory.mock.calls).toEqual([
    [{ source: "opencode", range: "30d", window: "7d" }],
  ]);
  expect(source.weeklyQuota).not.toHaveBeenCalled();
  expect(source.overview).not.toHaveBeenCalled();
  expect(source.quotaResets).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "rolling" }));
  await waitFor(() =>
    expect(source.quotaHistory).toHaveBeenCalledWith({
      source: "opencode",
      range: "30d",
      window: "rolling",
    }),
  );
  expect(source.weeklyQuota).not.toHaveBeenCalled();
});

it.each([
  { windows: ["rolling"], showSelector: false },
  { windows: ["5h", "rolling", "monthly"], showSelector: true },
] satisfies Array<{ windows: Array<QuotaHistoryWindow>; showSelector: boolean }>)(
  "opens rolling history for All accounts with windows $windows",
  async ({ windows, showSelector }) => {
    const source = scopedSource();
    source.quotaHistory.mockImplementation(async (input) => {
      const history = scopedHistory(input);
      return {
        ...history,
        available_windows: [{ source: "opencode", account: "Go#2", windows }],
        series: input.window === "rolling" ? history.series : [],
      };
    });
    const { router, queryClient } = createRouterFor(source, "/quotas/opencode");
    rendered(router, queryClient);

    expect(
      await screen.findByRole("group", { name: /Go#2 .* rolling remaining quota chart/u }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText("No quota history")).toBeNull();
    const selector = screen.queryByRole("group", { name: "Quota window" });
    expect(Boolean(selector)).toBe(showSelector);
    expect(source.quotaHistory.mock.calls).toEqual([
      [{ source: "opencode", range: "30d", window: "7d" }],
      [{ source: "opencode", range: "30d", window: "rolling" }],
    ]);
  },
);

it("opens short-only history for All accounts only after the user requests it", async () => {
  const source = scopedSource();
  source.quotaHistory.mockImplementation(async (input) => {
    const history = scopedHistory(input);
    return {
      ...history,
      available_windows: [{ source: "agy", account: "Google#1", windows: ["5h"] }],
      series: input.window === "5h" ? history.series : [],
    };
  });
  const { router, queryClient } = createRouterFor(source, "/quotas/google/7d");
  rendered(router, queryClient);

  const load = await screen.findByRole("button", { name: "Load 5h history" });
  expect(screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("group", { name: "Quota window" })).toBeNull();
  expect(screen.queryByText("No quota history")).toBeNull();
  expect(source.quotaHistory.mock.calls).toEqual([[{ source: "agy", range: "7d", window: "7d" }]]);

  fireEvent.click(load);
  expect(
    await screen.findByRole("group", { name: /Google#1 .* 5h remaining quota chart/u }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Load 5h history" })).toBeNull();
  expect(source.quotaHistory.mock.calls.at(-1)).toEqual([
    { source: "agy", range: "7d", window: "5h" },
  ]);
});

it("uses the selected account's available windows and hides the single-window selector", async () => {
  const source = scopedSource();
  source.quotaHistory.mockImplementation(async (input) => {
    const history = scopedHistory(input);
    return {
      ...history,
      available_windows: [
        { source: "agy", account: "Google#1", windows: ["7d", "5h"] },
        { source: "agy", account: "Google#2", windows: ["7d"] },
        { source: "agy", account: "Google#3", windows: ["5h"] },
      ],
      series:
        input.window === "5h"
          ? history.series.map((series) => ({ ...series, account: "Google#3", slot: "short" }))
          : history.series.flatMap((series) => [series, { ...series, account: "Google#2" }]),
    };
  });
  const { router, queryClient } = createRouterFor(source, "/quotas/google/7d");
  rendered(router, queryClient);

  const accounts = await screen.findByRole("group", { name: "Quota accounts" });
  expect(screen.getByRole("group", { name: "Quota window" })).toBeTruthy();
  expect(source.quotaHistory.mock.calls).toEqual([[{ source: "agy", range: "7d", window: "7d" }]]);

  fireEvent.click(within(accounts).getByRole("button", { name: "Google#3" }));
  const load = await screen.findByRole("button", { name: "Load 5h history" });
  expect(source.quotaHistory.mock.calls).toEqual([[{ source: "agy", range: "7d", window: "7d" }]]);
  fireEvent.click(load);
  expect(await screen.findByRole("heading", { name: "Google#3" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Google#1" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Quota window" })).toBeNull();
  expect(source.quotaHistory.mock.calls.at(-1)).toEqual([
    { source: "agy", range: "7d", window: "5h" },
  ]);

  fireEvent.click(within(accounts).getByRole("button", { name: "Google#2" }));
  expect(await screen.findByRole("heading", { name: "Google#2" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Google#3" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Quota window" })).toBeNull();
});

it("shows weekly deadline evidence for Google and ChatGPT mid-cycle events", async () => {
  const reset = {
    source: "agy",
    account: "Google#1",
    bucket_id: "Gemini Models",
    slot: "gemini-weekly",
    kind: "mid_cycle_reset" as const,
    reset_scope: "full" as const,
    window_start: "2026-01-01T00:00:00Z",
    detected_at: "2026-01-01T01:00:00Z",
    before_remaining_percent: 86.4,
    after_remaining_percent: 100,
    before_resets_at: "2026-01-05T00:00:00Z",
    after_resets_at: "2026-01-05T00:00:00.000Z",
  };
  const source = {
    ...scopedSource(),
    quotaResets: async () => ({
      generated_at: FIXED_NOW,
      resets: [
        {
          ...reset,
          first_consumption: {
            sampled_at: "2026-01-01T01:30:00Z",
            resets_at: reset.after_resets_at,
          },
        },
        {
          ...reset,
          account: "Google#2",
          first_consumption: {
            sampled_at: "2026-01-01T01:30:00Z",
            resets_at: "2026-01-08T01:30:00Z",
          },
        },
        {
          ...reset,
          source: "codex",
          account: "ChatGPT#1",
          bucket_id: "codex",
          slot: "weekly",
          after_resets_at: "2026-01-08T01:00:00Z",
        },
      ],
    }),
  };
  const { router, queryClient } = createRouterFor(source, "/quotas/resets", "tz=UTC");
  rendered(router, queryClient);
  const table = await screen.findByRole("region", { name: "Reset events table" });
  expect(
    within(table).getByRole("row", { name: /Google#1.*Same deadline at first use/u }),
  ).toBeTruthy();
  expect(
    within(table).getByRole("row", { name: /Google#2.*Deadline moved later at first use.*Jan 8/u }),
  ).toBeTruthy();
  expect(within(table).getByRole("row", { name: /ChatGPT#1.*Deadline moved later/u })).toBeTruthy();
});

it("opens the standalone reset log with only the bounded 7d reset query", async () => {
  const source = scopedSource();
  const { router, queryClient } = createRouterFor(source, "/quotas/resets", "tz=UTC");
  rendered(router, queryClient);

  expect(await screen.findByRole("heading", { name: "Reset history" })).toBeTruthy();
  expect(source.quotaResets.mock.calls).toEqual([[{ range: "7d", limit: 50 }]]);
  expect(source.quotaHistory).not.toHaveBeenCalled();
  expect(source.weeklyQuota).not.toHaveBeenCalled();
  expect(source.overview).not.toHaveBeenCalled();
  expect(source.range).not.toHaveBeenCalled();
  expect(source.history).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "Mid-cycle only" }));
  await waitFor(() =>
    expect(source.quotaResets).toHaveBeenCalledWith({ range: "7d", limit: 50, midCycleOnly: true }),
  );
});

it("keeps the same Google history view while the selected longer range loads", async () => {
  let resolveRange: (() => void) | undefined;
  const source = scopedSource();
  source.quotaHistory.mockImplementation(async (input) => {
    if (input.range === "30d") {
      await new Promise<void>((resolve) => {
        resolveRange = resolve;
      });
    }
    return scopedHistory(input);
  });
  const { router, queryClient } = createRouterFor(source, "/quotas/google/7d", "tz=UTC");
  rendered(router, queryClient);

  const initialView = await screen.findByRole("heading", { name: "Quota remaining history" });
  expect(await screen.findByRole("heading", { name: "Google#1 7d" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "30d" }));
  await waitFor(() => {
    expect(resolveRange).toBeDefined();
    expect(screen.getByRole("button", { name: "30d" }).getAttribute("aria-pressed")).toBe("true");
  });
  expect(router.state.location.pathname).toBe("/quotas/google/30d");
  expect(screen.getByRole("heading", { name: "Quota remaining history" })).toBe(initialView);
  expect(screen.getByRole("heading", { name: "Google#1 7d" })).toBeTruthy();
  expect(screen.queryByText("Loading quotas…")).toBeNull();

  resolveRange?.();
  expect(await screen.findByRole("heading", { name: "Google#1 30d" })).toBeTruthy();
  expect(source.weeklyQuota.mock.calls).toEqual([[{ source: "agy", weeks: 12 }]]);
  expect(source.quotaHistory.mock.calls).toEqual([
    [{ source: "agy", range: "7d", window: "7d" }],
    [{ source: "agy", range: "30d", window: "7d" }],
  ]);
});

it("clears Google data as soon as ChatGPT is selected and loads only the destination platform", async () => {
  let resolveChatGPT: (() => void) | undefined;
  const source = scopedSource();
  source.quotaHistory.mockImplementation(async (input) => {
    if (input.source === "codex") {
      await new Promise<void>((resolve) => {
        resolveChatGPT = resolve;
      });
    }
    return scopedHistory(input);
  });
  const { router, queryClient } = createRouterFor(source, "/quotas/google/7d", "tz=UTC");
  rendered(router, queryClient);

  expect(await screen.findByRole("heading", { name: "Google#1" })).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "ChatGPT" }));
  await waitFor(() => {
    expect(resolveChatGPT).toBeDefined();
    expect(screen.getByRole("link", { name: "ChatGPT" }).getAttribute("aria-current")).toBe("page");
  });
  expect(screen.queryByRole("heading", { name: "Google#1" })).toBeNull();

  resolveChatGPT?.();
  expect(await screen.findByRole("heading", { name: "ChatGPT#1" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Google#1" })).toBeNull();
  expect(source.weeklyQuota.mock.calls).toEqual([
    [{ source: "agy", weeks: 12 }],
    [{ source: "codex", weeks: 12 }],
  ]);
  expect(source.quotaHistory.mock.calls).toEqual([
    [{ source: "agy", range: "7d", window: "7d" }],
    [{ source: "codex", range: "30d", window: "7d" }],
  ]);
});

it("redirects a legacy usage range URL to the window path and loads only that window", async () => {
  const source = scopedSource();
  const { router, queryClient } = createRouterFor(source, "usage", "tz=UTC&range=7d");
  rendered(router, queryClient);

  expect(await screen.findByText("Rolling breakdown · 7d")).toBeTruthy();
  expect(router.state.location.pathname).toBe("/usage/7d");
  expect(router.state.location.search).toEqual({ tz: "UTC" });
  expect(source.range.mock.calls).toEqual([[{ timezone: "UTC", window: "7d" }]]);
  expect(source.overview).not.toHaveBeenCalled();
});
