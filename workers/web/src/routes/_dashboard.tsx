import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { Outlet, createFileRoute, useRouterState } from "@tanstack/react-router";

import { DashboardHeader } from "@/components/dashboard-shell";
import { overviewQueryOptions, quotaHistoryQueryOptions } from "../query/dashboard";
import { validateDashboardSearch, validateQuotasSearch } from "../search";

export const Route = createFileRoute("/_dashboard")({
  component: DashboardLayout,
});

function DashboardLayout() {
  const { dataSource } = Route.useRouteContext();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const rawSearch = useRouterState({ select: (state) => state.location.search });
  const search = validateDashboardSearch(rawSearch);
  const quotaSearch = validateQuotasSearch(pathname === "/quotas" ? rawSearch : { tz: search.tz });
  const view = pathname === "/usage" ? "usage" : pathname === "/quotas" ? "quotas" : "overview";
  const queryClient = useQueryClient();
  const overview = useQuery({
    ...overviewQueryOptions(dataSource, search),
    // The header only mirrors the route loader's cached overview; it must not
    // start a second fetch while a route error is on screen.
    enabled: false,
  });
  const quotas = useQuery({
    ...quotaHistoryQueryOptions(dataSource, {
      source: "agy",
      range: quotaSearch.range,
      window: "7d",
    }),
    enabled: false,
  });
  const quotasFetching =
    useIsFetching({ queryKey: ["quota-history"] }) +
    useIsFetching({ queryKey: ["quota-weekly-value"] }) +
    useIsFetching({ queryKey: ["quota-resets"] });
  const overviewFetching = useIsFetching({ queryKey: ["overview"] });
  const rangeFetching = useIsFetching({ queryKey: ["usage-range"] });
  const historyFetching = useIsFetching({ queryKey: ["balance-history"] });
  const refreshing =
    view === "quotas"
      ? quotasFetching > 0
      : overviewFetching + (view === "usage" ? rangeFetching : historyFetching) > 0;

  return (
    <div className="min-h-screen overflow-x-clip">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-3 py-4 sm:px-6 lg:px-8">
        <DashboardHeader
          view={view}
          search={search}
          quotaSearch={quotaSearch}
          generatedAt={
            (view === "quotas" ? quotas.data?.generated_at : overview.data?.generated_at) ?? null
          }
          refreshing={refreshing}
          onRefresh={() => {
            if (view === "quotas") {
              void queryClient.invalidateQueries({ queryKey: ["quota-history"] });
              void queryClient.invalidateQueries({ queryKey: ["quota-weekly-value"] });
              void queryClient.invalidateQueries({ queryKey: ["quota-resets"] });
              return;
            }
            void queryClient.invalidateQueries({ queryKey: ["overview"] });
            if (view === "usage") {
              void queryClient.invalidateQueries({ queryKey: ["usage-range"] });
            } else {
              void queryClient.invalidateQueries({ queryKey: ["balance-history"] });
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
