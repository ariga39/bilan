import type { QuotaRange } from "@bilan/shared";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { DashboardErrorNotice, DashboardPending } from "@/components/dashboard-shell";
import { QuotasDashboard } from "@/quotas";
import { quotaHistoryQueryOptions, weeklyQuotaQueryOptions } from "../../query/dashboard";
import { validateQuotasSearch } from "../../search";

export const Route = createFileRoute("/_dashboard/quotas")({
  validateSearch: validateQuotasSearch,
  loaderDeps: ({ search }) => ({ range: search.range }),
  loader: async ({ context: { queryClient, dataSource }, deps: { range } }) => {
    await Promise.all([
      queryClient.ensureQueryData(
        quotaHistoryQueryOptions(dataSource, { source: "agy", range, window: "7d" }),
      ),
      queryClient.ensureQueryData(
        weeklyQuotaQueryOptions(dataSource, { source: "agy", weeks: 12 }),
      ),
    ]);
  },
  headers: () => ({ "Cache-Control": "private, no-store" }),
  pendingComponent: () => <DashboardPending label="Loading quotas…" />,
  errorComponent: ({ error }) => (
    <DashboardErrorNotice error={error} queryKeys={["quota-history", "quota-weekly-value"]} />
  ),
  component: QuotasRoute,
});

function QuotasRoute() {
  const search = validateQuotasSearch(Route.useSearch());
  const navigate = Route.useNavigate();
  const { dataSource } = Route.useRouteContext();
  const history = useSuspenseQuery({
    ...quotaHistoryQueryOptions(dataSource, { source: "agy", range: search.range, window: "7d" }),
    refetchInterval: 60_000,
  });
  const weekly = useSuspenseQuery({
    ...weeklyQuotaQueryOptions(dataSource, { source: "agy", weeks: 12 }),
    refetchInterval: 60_000,
  });
  const [shortWindowRequested, setShortWindowRequested] = useState(false);
  const short = useQuery({
    ...quotaHistoryQueryOptions(dataSource, { source: "agy", range: search.range, window: "5h" }),
    enabled: shortWindowRequested,
  });
  return (
    <QuotasDashboard
      search={search}
      history={history.data}
      shortHistory={short.data}
      shortPending={short.isFetching}
      shortError={short.isError}
      onRequestShort={() => setShortWindowRequested(true)}
      weekly={weekly.data}
      refreshError={history.isError || weekly.isError}
      onRangeChange={(range: QuotaRange) => {
        void navigate({ search: { ...search, range } });
      }}
      onTimezoneChange={(tz: string) => {
        void navigate({ search: { ...search, tz } });
      }}
    />
  );
}
