/* oxlint-disable typescript/no-unsafe-assignment -- TanStack Router generated search types */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";

import { DashboardErrorNotice, DashboardPending } from "@/components/dashboard-shell";
import { UsageDashboard } from "@/usage";
import { overviewQueryOptions, usageRangeQueryOptions } from "../../query/dashboard";
import { usageSearch, validateDashboardSearch } from "../../search";

export const Route = createFileRoute("/_dashboard/usage")({
  validateSearch: (raw: unknown) => usageSearch(validateDashboardSearch(raw)),
  beforeLoad: ({ location, search }) => {
    if (new URLSearchParams(location.searchStr).has("month")) {
      // oxlint-disable-next-line typescript/only-throw-error -- Redirect historical bookmarks to the rolling URL.
      throw redirect({ to: "/usage", search: usageSearch(search), replace: true });
    }
  },
  loaderDeps: ({ search }) => validateDashboardSearch(search),
  loader: async ({ context, deps }) => {
    await context.queryClient.query(overviewQueryOptions(context.dataSource, deps));
    // Secondary rolling usage failures must not replace the route or navigation.
    await context.queryClient.prefetchQuery(usageRangeQueryOptions(context.dataSource, deps));
  },
  headers: () => ({ "Cache-Control": "private, no-store" }),
  pendingComponent: () => <DashboardPending label="Loading usage…" />,
  errorComponent: UsageError,
  component: UsageRoute,
});

function UsageError({ error }: { error: unknown }) {
  return <DashboardErrorNotice error={error} queryKeys={["overview", "usage-range"]} />;
}

function UsageRoute() {
  const search = validateDashboardSearch(Route.useSearch());
  const { dataSource } = Route.useRouteContext();
  const navigate = useNavigate();
  const overview = useQuery({
    ...overviewQueryOptions(dataSource, search),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const range = useQuery({
    ...usageRangeQueryOptions(dataSource, search),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const refreshError =
    overview.isError && overview.data
      ? "Overview refresh failed. Showing cached data."
      : range.isError && range.data
        ? "Rolling usage refresh failed. Showing cached data."
        : null;

  if (overview.data === undefined) {
    return <DashboardPending label="Loading usage…" />;
  }

  return (
    <UsageDashboard
      search={search}
      overview={overview.data}
      range={range.data ?? null}
      overviewUpdating={overview.isPlaceholderData}
      rangeLoading={range.isPending}
      rangeUpdating={range.isPlaceholderData}
      rangeError={
        range.isError && range.data === undefined ? "Rolling usage could not be loaded." : null
      }
      refreshError={refreshError}
      onTimezoneChange={(tz) => {
        void navigate({ to: "/usage", search: usageSearch({ ...search, tz }) });
      }}
      onWindowChange={(window) => {
        void navigate({ to: "/usage", search: usageSearch({ ...search, range: window }) });
      }}
    />
  );
}
