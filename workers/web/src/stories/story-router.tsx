import type {
  BalanceHistoryResponse,
  OverviewResponse,
  QuotaHistoryResponse,
  QuotaResetsResponse,
  QuotaSubject,
  WeeklyQuotaResponse,
  UsageRangeResponse,
  UsageRangeWindow,
} from "@bilan/shared";
import {
  anonymizeUsageAccounts as anonymizeUsageAccountsShared,
  buildDashboardAccountLabels as buildDashboardAccountLabelsShared,
  dashboardQuotaSubjects as dashboardQuotaSubjectsShared,
} from "@bilan/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Outlet, RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { useMemo } from "react";

import { activityFixture } from "./activity-fixture";
import { DashboardPending } from "@/shell/dashboard-shell";

import {
  buildAgyMixedRange,
  buildEmptyHistory,
  buildEmptyOverview,
  buildEmptyRange,
  buildPopulatedHistory,
  buildPopulatedOverview,
  buildPopulatedRange,
  buildSparseRange,
  FIXTURE_MONTH,
  FIXED_NOW,
  FIXTURE_TIMEZONE,
} from "./fixtures";
import { quotaHistoryFixture, weeklyQuotaFixture } from "./quota-fixtures";
import type { QuotaStory } from "./quota-fixtures";
import type { StorybookScenario } from "./scenarios";
import { buildScenarioOverview } from "./scenarios";
import type { DashboardDataSource, UsageInput, UsageRangeInput } from "../query/dashboard";
import { quotaTabDescriptors } from "../client-plugins";
import { subscriptionPlugin } from "../plugins";
import type { BalanceProvider, QuotaSourceSlug } from "../plugins";
import { usageHref } from "../search";
import { routeTree } from "../routeTree.gen";

// Storybook owns the iframe document. Mount only the matched page inside its canvas.
routeTree.update({ component: Outlet });

const buildDashboardAccountLabels: typeof buildDashboardAccountLabelsShared = (subjects) =>
  buildDashboardAccountLabelsShared(subjects, subscriptionPlugin);
const dashboardQuotaSubjects = (
  subjects: ReadonlyArray<QuotaSubject>,
  now: Date,
  labels?: ReadonlyMap<string, string>,
) => dashboardQuotaSubjectsShared(subjects, now, subscriptionPlugin, labels);
const anonymizeUsageAccounts = <T extends { source: string; account?: string | null | undefined }>(
  items: ReadonlyArray<T>,
  labels?: ReadonlyMap<string, string>,
) => anonymizeUsageAccountsShared(items, labels, subscriptionPlugin);

function overviewFor(input: UsageInput, scenario: StorybookScenario): OverviewResponse {
  const base =
    scenario === "empty"
      ? buildEmptyOverview(input.timezone, input.month)
      : buildPopulatedOverview(input.timezone, input.month);
  return {
    ...buildScenarioOverview(base, scenario),
    activity_today:
      scenario === "empty"
        ? null
        : {
            merged_today: 1,
            opened_today: 3,
            attention_count: scenario === "stale" ? 0 : 4,
            active_repos_today: 2,
            coverage_complete: scenario !== "stale",
            synced_at: FIXED_NOW,
          },
  };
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
      activity: pending,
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
      activity: failure,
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
      const resets = quotaTabDescriptors()
        .filter((descriptor) => source === undefined || descriptor.plugin.id === source)
        .flatMap(
          (descriptor) =>
            quotaHistoryFixture(
              { source: descriptor.plugin.id, range, window: window ?? "7d" },
              quotaStory,
            ).resets,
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
    activity: async (input) => activityFixture(input, scenario),
    overview: async (input) => visibleOverview(overviewFor(input, scenario)),

    range: async (input) => visibleRange(rangeFor(input, scenario)),
    history: async (provider: BalanceProvider) =>
      scenario === "empty" ? buildEmptyHistory(provider) : buildPopulatedHistory(provider),
  };
}

export interface StoryArgs {
  scenario: StorybookScenario;
  view?: "activity" | "overview" | "usage" | "quotas";
  quotaStory?: QuotaStory;
  quotaView?: QuotaSourceSlug | "resets";
  timezone?: string;

  range?: UsageRangeWindow;
}

export function StoryRouter({
  scenario,
  view,
  timezone,

  range,
  quotaStory = scenario === "empty" ? "empty" : "default",
  quotaView = "google",
}: StoryArgs) {
  const { queryClient, router } = useMemo(() => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    });
    const router = createRouter({
      routeTree,
      context: { queryClient, dataSource: createDataSource(scenario, quotaStory) },
      history: createMemoryHistory({
        initialEntries: [
          view === "activity"
            ? "/activity?tz=" + encodeURIComponent(timezone ?? FIXTURE_TIMEZONE)
            : view === "usage"
              ? usageHref({ tz: timezone ?? FIXTURE_TIMEZONE }, range)
              : view === "quotas"
                ? `/quotas/${quotaView}?tz=${encodeURIComponent(timezone ?? FIXTURE_TIMEZONE)}`
                : `/?tz=${encodeURIComponent(timezone ?? FIXTURE_TIMEZONE)}`,
        ],
      }),
      defaultPreload: "intent",
      defaultPreloadStaleTime: 0,
    });
    return { queryClient, router };
  }, [quotaStory, quotaView, range, scenario, timezone, view]);

  if (scenario === "loading") {
    return <DashboardPending label={view === "usage" ? "Loading usage…" : "Loading overview…"} />;
  }
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}
