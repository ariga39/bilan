import type {
  QuotaHistoryInput,
  QuotaReset,
  QuotaResetsInput,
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

type FixtureDataSource = Omit<DashboardDataSource, "quotaHistory" | "weeklyQuota" | "quotaResets"> &
  Partial<Pick<DashboardDataSource, "quotaHistory" | "weeklyQuota" | "quotaResets">>;

function createRouterFor(
  dataSource: FixtureDataSource,
  view: "overview" | "usage",
  initialSearch = `tz=UTC&month=${FIXTURE_MONTH}`,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  });
  const router = createRouter({
    routeTree,
    context: {
      queryClient,
      dataSource: {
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
      initialEntries: [`${view === "usage" ? "/usage" : "/"}?${initialSearch}`],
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

  it("switches rolling intervals through route search and updates the breakdown", async () => {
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
    expect(router.state.location.search).toMatchObject({
      tz: "UTC",
      range: "7d",
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "7d" }).getAttribute("aria-pressed")).toBe("true");
    });
    expect(await screen.findByText("Rolling breakdown · 7d")).toBeTruthy();
  });

  it("keeps the usage page mounted without flashing a loader while switching timezone", async () => {
    let resolveNextOverview: ((value: ReturnType<typeof buildPopulatedOverview>) => void) | null =
      null;
    const dataSource: FixtureDataSource = {
      overview: (input) => {
        if (input.timezone === "Asia/Shanghai") {
          return new Promise((resolve) => {
            resolveNextOverview = resolve;
          });
        }
        return Promise.resolve(buildPopulatedOverview(input.timezone, input.month));
      },

      range: async (input) => buildPopulatedRange(input.timezone, input.window),
      history: async (provider) => buildPopulatedHistory(provider),
    };
    const { router, queryClient } = createRouterFor(dataSource, "usage");
    rendered(router, queryClient);

    expect(await screen.findByText("Rolling usage")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Timezone"), { target: { value: "Asia/Shanghai" } });

    await waitFor(() => {
      expect(resolveNextOverview).not.toBeNull();
    });
    expect(screen.queryByText("Loading usage…")).toBeNull();
    expect(screen.getByText("Rolling usage")).toBeTruthy();
    expect(screen.getByText("Rolling breakdown · 24h")).toBeTruthy();

    resolveNextOverview!(buildPopulatedOverview("Asia/Shanghai", FIXTURE_MONTH));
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
    expect(router.state.location.pathname).toBe("/usage");
    expect(router.state.location.search).toEqual({ tz: "UTC", range: "24h" });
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

  it("keeps shared navigation visible when the usage route fails", async () => {
    const dataSource: FixtureDataSource = {
      overview: async () => {
        throw new Error("usage load failed");
      },

      range: async (input: UsageRangeInput) => buildPopulatedRange(input.timezone, input.window),
      history: async (provider) => buildPopulatedHistory(provider),
    };
    const { router, queryClient } = createRouterFor(dataSource, "usage");
    rendered(router, queryClient);

    expect(await screen.findByText("Dashboard data could not be loaded.")).toBeTruthy();
    expect(screen.getByText("usage load failed")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Overview" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Usage" })).toBeTruthy();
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

it("opens Google quotas and independently scopes the reset log to the selected range and filter", async () => {
  const generated_at = FIXED_NOW;
  const subject = {
    source: "agy",
    account: "Google#1",
    bucket_id: "Gemini Models",
    slot: "weekly",
  } as const;
  const historyCalls: Array<QuotaHistoryInput> = [];
  const weeklyCalls: Array<WeeklyQuotaInput> = [];
  const resetCalls: Array<QuotaResetsInput> = [];
  const scheduled: QuotaReset = {
    ...subject,
    kind: "scheduled_reset",
    reset_scope: null,
    window_start: FIXED_NOW,
    detected_at: FIXED_NOW,
    before_remaining_percent: 14,
    after_remaining_percent: 90,
    before_resets_at: null,
    after_resets_at: null,
  };
  const shortRefill: QuotaReset = {
    ...scheduled,
    bucket_id: "Claude pool",
    slot: "five-hour",
    kind: "mid_cycle_reset",
    reset_scope: "partial",
  };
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
        resets: input.window === "5h" ? [] : [scheduled],
      };
    },
    quotaResets: async (input: QuotaResetsInput) => {
      resetCalls.push(input);
      return {
        generated_at,
        resets: input.midCycleOnly ? [shortRefill] : [shortRefill, scheduled],
      };
    },
    weeklyQuota: async (input: WeeklyQuotaInput) => {
      weeklyCalls.push(input);
      return {
        generated_at,
        series: [
          {
            ...subject,
            cycles: [16.72, 0.75, 0, null].map((observed_usd, index) => ({
              started_at: new Date(
                Date.parse(FIXED_NOW) - (3 - index) * 7 * 86_400_000,
              ).toISOString(),
              ended_at: new Date(
                Date.parse(FIXED_NOW) - (3 - index) * 7 * 86_400_000,
              ).toISOString(),
              latest_resets_at: null,
              in_progress: observed_usd === null,
              used_percent: 2,
              segment_count: 1,
              mid_cycle_resets: 0,
              observed_usd,
              implied_weekly_usd: null,
              priced_ratio: null,
              top_models: [],
              unpriced_models: [],
              status: "insufficient_sample" as const,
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
  expect(screen.getByRole("heading", { name: "Google quotas" })).toBeTruthy();
  expect(await screen.findByText("Google#1 · Claude pool · 5h")).toBeTruthy();
  expect(resetCalls).toEqual([{ source: "agy", range: "30d", limit: 50 }]);
  expect(historyCalls).toEqual([{ source: "agy", range: "30d", window: "7d" }]);
  fireEvent.click(screen.getByRole("button", { name: "5h" }));
  expect(
    await screen.findByRole("group", {
      name: "Google#1 · Gemini Models · 5h remaining quota chart",
    }),
  ).toBeTruthy();
  expect(historyCalls).toContainEqual({ source: "agy", range: "30d", window: "5h" });
  expect(screen.getByText("NA", { selector: "span" })).toBeTruthy();
  fireEvent.click(screen.getByText("Weekly cycles (4)"));
  const cycleRows = within(
    screen.getByRole("region", { name: "Google#1 · Gemini Models weekly cycles" }),
  ).getAllByRole("row");
  expect(cycleRows.slice(1).map((row) => within(row).getAllByRole("cell")[2]?.textContent)).toEqual(
    ["NA", "$0", "<$1", "$17"],
  );
  expect(screen.getByText("Scheduled", { selector: "td span" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Mid-cycle only" }));
  await waitFor(() => {
    expect(resetCalls).toContainEqual({
      source: "agy",
      range: "30d",
      limit: 50,
      midCycleOnly: true,
    });
    expect(screen.queryByText("Scheduled", { selector: "td span" })).toBeNull();
  });
  expect(await screen.findByText("Mid-cycle refill", { selector: "td span" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "90d" }));
  await waitFor(() =>
    expect(historyCalls).toContainEqual({ source: "agy", range: "90d", window: "7d" }),
  );
  await waitFor(() =>
    expect(resetCalls).toContainEqual({
      source: "agy",
      range: "90d",
      limit: 50,
      midCycleOnly: true,
    }),
  );
  expect(resetCalls).not.toContainEqual({ source: "agy", range: "90d", limit: 50 });
  expect(router.state.location.search).toMatchObject({ range: "90d", tz: "UTC" });
});
