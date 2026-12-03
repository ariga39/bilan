import type { QuotaRange } from "@bilan/shared";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { DashboardErrorNotice, DashboardPending } from "@/components/dashboard-shell";
import { QuotasDashboard } from "@/quotas";
import { quotaHistoryQueryOptions, weeklyQuotaQueryOptions } from "../../query/dashboard";
import { validateQuotasSearch } from "../../search";

export const Route = createFileRoute("/_dashboard/quotas")({
  validateSearch: validateQuotasSearch,
  loaderDeps: ({ search }) => ({ range: search.range }),
  loader: async ({ context: { queryClient, dataSource }, deps: { range } }) => {
    await Promise.all([
      queryClient.ensureQueryData(quotaHistoryQueryOptions(dataSource, range)),
      queryClient.ensureQueryData(weeklyQuotaQueryOptions(dataSource)),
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
    ...quotaHistoryQueryOptions(dataSource, search.range),
    refetchInterval: 60_000,
  });
  const weekly = useSuspenseQuery({
    ...weeklyQuotaQueryOptions(dataSource),
    refetchInterval: 60_000,
  });
  return (
    <QuotasDashboard
      search={search}
      history={history.data}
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
