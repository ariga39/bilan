import { isUsageRangeWindow } from "@bilan/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";

import { DashboardErrorNotice, DashboardPending } from "@/shell/dashboard-shell";
import { UsageDashboard } from "@/pages/usage";
import { usageRangeQueryOptions } from "../../query/dashboard";
import { displayTimezone } from "../../search";

export const Route = createFileRoute("/_dashboard/usage/$window")({
  beforeLoad: ({ params: { window } }) => {
    if (!isUsageRangeWindow(window)) {
      // oxlint-disable-next-line typescript/only-throw-error -- TanStack Router control-flow signal
      throw notFound();
    }
    return { window };
  },
  loaderDeps: ({ search }) => ({ timezone: displayTimezone(search) }),
  loader: async ({ context, deps }) => {
    if (typeof document === "undefined") {
      await context.queryClient.prefetchQuery(
        usageRangeQueryOptions(context.dataSource, {
          timezone: deps.timezone,
          window: context.window,
        }),
      );
    }
  },
  headers: () => ({ "Cache-Control": "private, no-store" }),
  pendingComponent: () => <DashboardPending label="Loading usage…" />,
  errorComponent: ({ error }) => <DashboardErrorNotice error={error} queryKeys={["usage-range"]} />,
  component: UsageRoute,
});

function UsageRoute() {
  const search = Route.useSearch();
  const timezone = displayTimezone(search);
  const { dataSource, window } = Route.useRouteContext();
  const navigate = Route.useNavigate();
  const range = useQuery({
    ...usageRangeQueryOptions(dataSource, { timezone, window }),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  return (
    <UsageDashboard
      window={window}
      timezone={timezone}
      range={range.data ?? null}
      rangeLoading={range.isPending}
      rangeUpdating={range.isPlaceholderData}
      rangeError={
        range.isError && range.data === undefined ? "Rolling usage could not be loaded." : null
      }
      refreshError={
        range.isError && range.data ? "Rolling usage refresh failed. Showing cached data." : null
      }
      onTimezoneChange={(tz: string) => {
        void navigate({ to: "/usage/$window", params: { window }, search: { tz } });
      }}
      onWindowChange={(next: typeof window) => {
        void navigate({ to: "/usage/$window", params: { window: next }, search });
      }}
    />
  );
}
