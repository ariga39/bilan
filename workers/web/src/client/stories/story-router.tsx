import type {
  BalanceHistoryResponse,
  BalanceProvider,
  OverviewResponse,
  QuotaHistoryResponse,
  QuotaResetsResponse,
  QuotaRange,
  WeeklyQuotaResponse,
  UsageRangeResponse,
  UsageRangeWindow,
} from "@bilan/shared";
import {
  anonymizeUsageAccounts,
  buildDashboardAccountLabels,
  dashboardQuotaSubjects,
} from "@bilan/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Outlet, RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { useMemo } from "react";

import { DashboardPending } from "@/components/dashboard-shell";

import {
  buildAgyMixedRange,
  buildEmptyHistory,
  buildEmptyOverview,
  buildEmptyRange,
  buildPopulatedHistory,
  buildPopulatedOverview,
  buildPopulatedRange,
  buildSparseRange,
  FIXED_NOW,
  FIXTURE_MONTH,
  FIXTURE_TIMEZONE,
} from "./fixtures";
import { quotaHistoryFixture, weeklyQuotaFixture } from "./quota-fixtures";
import type { QuotaStory } from "./quota-fixtures";
import type { StorybookScenario } from "./scenarios";
import { buildScenarioOverview } from "./scenarios";
import type { DashboardDataSource, UsageInput, UsageRangeInput } from "../../query/dashboard";
import { usageHref, validateQuotasSearch } from "../../search";
import { routeTree } from "../../routeTree.gen";

// Storybook owns the iframe document. Mount only the matched page inside its canvas.
routeTree.update({ component: Outlet });

function overviewFor(input: UsageInput, scenario: StorybookScenario): OverviewResponse {
  const base =
    scenario === "empty"
      ? buildEmptyOverview(input.timezone, input.month)
      : buildPopulatedOverview(input.timezone, input.month);
  return buildScenarioOverview(base, scenario);
}

/** Storybook data sources stand in for the server functions, which own the public projection (anonymous labels + visibility). */
function visibleOverview(overview: OverviewResponse): OverviewResponse {
  const accountLabels = buildDashboardAccountLabels(overview.quotas.subjects);
  return {
    ...overview,
    usage: {
      ...overview.usage,
      rows: anonymizeUsageAccounts(overview.usage.rows, accountLabels),
    },
    quotas: {
      ...overview.quotas,
      subjects: dashboardQuotaSubjects(overview.quotas.subjects, new Date(overview.generated_at)),
    },
  };
}

function visibleRange(range: UsageRangeResponse): UsageRangeResponse {
  const known = buildDashboardAccountLabels([
    ...range.series.flatMap((item) =>
      item.account ? [{ source: item.source, account: item.account }] : [],
    ),
    ...range.rows.flatMap((row) =>
      row.account ? [{ source: row.source, account: row.account }] : [],
    ),
  ]);
  return {
    ...range,
    series: anonymizeUsageAccounts(range.series, known),
    rows: anonymizeUsageAccounts(range.rows, known),
  };
}

function rangeFor(input: UsageRangeInput, scenario: StorybookScenario): UsageRangeResponse {
  if (scenario === "usage-agy-mixed") {
    return buildAgyMixedRange(input.timezone, input.window);
  }
  if (scenario === "usage-sparse") {
    return buildSparseRange(input.timezone, input.window);
  }
  return scenario === "empty"
    ? buildEmptyRange(input.timezone, input.window)
    : buildPopulatedRange(input.timezone, input.window);
}

function pending<T>(): Promise<T> {
  return new Promise<T>(() => {
    // Intentionally pending for the loading story.
  });
}

function failure(): Promise<never> {
  return Promise.reject(new Error("The read API is unavailable."));
}

function createDataSource(
  scenario: StorybookScenario,
  quotaStory: QuotaStory,
): DashboardDataSource {
  if (scenario === "loading") {
    return {
      overview: pending<OverviewResponse>,

      range: pending<UsageRangeResponse>,
      history: pending<BalanceHistoryResponse>,
      quotaHistory: pending<QuotaHistoryResponse>,
      weeklyQuota: pending<WeeklyQuotaResponse>,
      quotaResets: pending<QuotaResetsResponse>,
    };
  }
  if (scenario === "failure") {
    return {
      overview: failure,

      range: failure,
      history: failure,
      quotaHistory: failure,
      weeklyQuota: failure,
      quotaResets: failure,
    };
  }
  const accounts = overviewFor({ timezone: FIXTURE_TIMEZONE, month: FIXTURE_MONTH }, scenario)
    .quotas.subjects;
  const quotaLabels = buildDashboardAccountLabels(
    [...accounts, ...weeklyQuotaFixture(12, quotaStory).series].sort(
      (a, b) => a.source.localeCompare(b.source) || a.account.localeCompare(b.account),
    ),
  );
  return {
    quotaHistory: async (input) => {
      const history = quotaHistoryFixture(input, quotaStory);
      return {
        ...history,
        series: anonymizeUsageAccounts(history.series, quotaLabels),
        resets: anonymizeUsageAccounts(history.resets, quotaLabels),
        available_windows: anonymizeUsageAccounts(history.available_windows, quotaLabels),
      };
    },
    quotaResets: async ({ source, range, window, limit = 50, midCycleOnly }) => {
      const resets = (["agy", "codex", "opencode"] as const)
        .filter((platform) => source === undefined || platform === source)
        .flatMap(
          (platform) =>
            quotaHistoryFixture({ source: platform, range, window: window ?? "7d" }, quotaStory)
              .resets,
        )
        .filter((reset) => !midCycleOnly || reset.kind === "mid_cycle_reset")
        .sort((a, b) => b.detected_at.localeCompare(a.detected_at))
        .slice(0, limit);
      return { generated_at: FIXED_NOW, resets: anonymizeUsageAccounts(resets, quotaLabels) };
    },
    weeklyQuota: async ({ source, weeks }) => {
      const value = weeklyQuotaFixture(weeks, quotaStory);
      return {
        ...value,
        series: anonymizeUsageAccounts(
          value.series.filter((series) => series.source === source),
          quotaLabels,
        ),
      };
    },
    overview: async (input) => visibleOverview(overviewFor(input, scenario)),

    range: async (input) => visibleRange(rangeFor(input, scenario)),
    history: async (provider: BalanceProvider) =>
      scenario === "empty" ? buildEmptyHistory(provider) : buildPopulatedHistory(provider),
  };
}

export interface StoryArgs {
  scenario: StorybookScenario;
  view?: "overview" | "usage" | "quotas";
  quotaStory?: QuotaStory;
  quotaRange?: QuotaRange;
  timezone?: string;
  month?: string;
  range?: UsageRangeWindow;
}

export function StoryRouter({
  scenario,
  view,
  timezone,
  month,
  range,
  quotaStory = scenario === "empty" ? "empty" : "default",
  quotaRange,
}: StoryArgs) {
  const queryClient = useMemo(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false, staleTime: 60_000 },
        },
      }),
    [],
  );
  const router = useMemo(
    () =>
      createRouter({
        routeTree,
        context: { queryClient, dataSource: createDataSource(scenario, quotaStory) },
        history: createMemoryHistory({
          initialEntries: [
            view === "usage"
              ? usageHref({ tz: timezone ?? FIXTURE_TIMEZONE, range })
              : view === "quotas"
                ? `/quotas?${new URLSearchParams({ ...validateQuotasSearch({ tz: timezone ?? FIXTURE_TIMEZONE, range: quotaRange }) })}`
                : `/?tz=${encodeURIComponent(timezone ?? FIXTURE_TIMEZONE)}&month=${month ?? FIXTURE_MONTH}`,
          ],
        }),
        defaultPreload: "intent",
        defaultPreloadStaleTime: 0,
      }),
    [month, queryClient, quotaRange, quotaStory, range, scenario, timezone, view],
  );

  if (scenario === "loading") {
    return <DashboardPending label={view === "usage" ? "Loading usage…" : "Loading overview…"} />;
  }
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}
