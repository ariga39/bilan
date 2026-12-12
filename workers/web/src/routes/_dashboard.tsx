import { isQuotaRange, isUsageRangeWindow } from "@bilan/shared";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { Outlet, createFileRoute, redirect, useMatches } from "@tanstack/react-router";

import { DashboardHeader } from "@/shell/dashboard-shell";
import { isQuotaSource, subscriptionPluginBySlug } from "../plugins";
import {
  DEFAULT_QUOTA_RANGE,
  QUOTA_RESET_SCOPE,
  overviewQueryOptions,
  quotaHistoryQueryOptions,
  quotaResetsQueryOptions,
  usageRangeQueryOptions,
} from "../query/dashboard";
import { displayTimezone, overviewInput, validateTimezoneSearch } from "../search";

export const Route = createFileRoute("/_dashboard")({
  validateSearch: validateTimezoneSearch,
  beforeLoad: ({ location, search }) => {
    const pathname = location.pathname.replace(/\/$/u, "") || "/";
    const incoming = new URLSearchParams(location.searchStr);
    if (
      pathname.startsWith("/activity") ||
      pathname === "/usage" ||
      pathname === "/quotas" ||
      (pathname === "/" && incoming.get("view") === "usage")
    ) {
      return;
    }
    const canonical = new URLSearchParams(search.tz ? { tz: search.tz } : {}).toString();
    if (incoming.toString() !== canonical) {
      // oxlint-disable-next-line typescript/only-throw-error -- TanStack Router control-flow signal
      throw redirect({
        href: location.pathname + (canonical ? "?" + canonical : ""),
        replace: true,
      });
    }
  },
  component: DashboardLayout,
});

function DashboardLayout() {
  const { dataSource } = Route.useRouteContext();
  const search = Route.useSearch();
  const pathname = useMatches({ select: (matches) => matches.at(-1)?.pathname ?? "/" });
  const [section, segment, range] = pathname.split("/").slice(1);
  const view =
    section === "activity"
      ? "activity"
      : section === "usage"
        ? "usage"
        : section === "quotas"
          ? "quotas"
          : "overview";
  const window = isUsageRangeWindow(segment) ? segment : "24h";
  const platform = section === "quotas" && segment ? subscriptionPluginBySlug(segment) : undefined;
  const quotaSource = platform && isQuotaSource(platform.id) ? platform.id : undefined;
  const onResets = view === "quotas" && segment === "resets";
  const queryClient = useQueryClient();
  // The header reflects the active route's cached timestamp without starting reads.
  const overview = useQuery({
    ...overviewQueryOptions(dataSource, overviewInput(search)),
    enabled: false,
  });
  const usage = useQuery({
    ...usageRangeQueryOptions(dataSource, { timezone: displayTimezone(search), window }),
    enabled: false,
  });
  const quotas = useQuery({
    ...quotaHistoryQueryOptions(dataSource, {
      source: quotaSource ?? "agy",
      range: isQuotaRange(range) ? range : DEFAULT_QUOTA_RANGE,
      window: "7d",
    }),
    enabled: false,
  });
  const resets = useQuery({
    ...quotaResetsQueryOptions(dataSource, QUOTA_RESET_SCOPE),
    enabled: false,
  });
  const quotaHistoryKey = ["quota-history", quotaSource];
  const weeklyQuotaKey = ["quota-weekly-value", quotaSource];
  const platformFetching =
    useIsFetching({ queryKey: quotaHistoryKey }) + useIsFetching({ queryKey: weeklyQuotaKey });
  const resetsFetching = useIsFetching({ queryKey: ["quota-resets"] });
  const overviewFetching =
    useIsFetching({ queryKey: ["overview"] }) + useIsFetching({ queryKey: ["balance-history"] });
  const activityFetching = useIsFetching({ queryKey: ["activity"] });
  const rangeFetching = useIsFetching({ queryKey: ["usage-range"] });
  const selected =
    view === "quotas" ? (onResets ? resets : quotas) : view === "usage" ? usage : overview;
  const refreshing =
    (view === "activity"
      ? activityFetching
      : view === "quotas"
        ? onResets
          ? resetsFetching
          : platformFetching
        : view === "usage"
          ? rangeFetching
          : overviewFetching) > 0;

  return (
    <div className="min-h-screen overflow-x-clip">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-3 py-4 sm:px-6 lg:px-8">
        <DashboardHeader
          view={view}
          search={search}
          usageWindow={window}
          generatedAt={view === "activity" ? null : (selected.data?.generated_at ?? null)}
          refreshing={refreshing}
          onRefresh={() => {
            const keys =
              view === "activity"
                ? [["activity"]]
                : view === "usage"
                  ? [["usage-range"]]
                  : view === "overview"
                    ? [["overview"], ["balance-history"]]
                    : onResets
                      ? [["quota-resets"]]
                      : [quotaHistoryKey, weeklyQuotaKey];
            for (const queryKey of keys) {
              void queryClient.invalidateQueries({ queryKey, type: "active" });
            }
          }}
        />
        <main className="flex min-w-0 flex-col gap-4">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
