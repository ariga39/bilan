import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { History } from "lucide-react";
import { useState } from "react";

import { DashboardErrorNotice, PageHeading } from "@/components/dashboard-shell";
import { TimezoneSelect } from "@/components/timezone-select";
import { ResetHistory } from "@/quotas";
import { QUOTA_RESET_SCOPE, quotaResetsQueryOptions } from "../../query/dashboard";
import { displayTimezone } from "../../search";

export const Route = createFileRoute("/_dashboard/quotas/resets")({
  loader: async ({ context }) => {
    if (typeof document === "undefined") {
      await context.queryClient.ensureQueryData(
        quotaResetsQueryOptions(context.dataSource, QUOTA_RESET_SCOPE),
      );
    }
  },
  errorComponent: ({ error }) => (
    <DashboardErrorNotice error={error} queryKeys={["quota-resets"]} />
  ),
  component: QuotaResetsRoute,
});

function QuotaResetsRoute() {
  const { dataSource } = Route.useRouteContext();
  const timezone = displayTimezone(Route.useSearch());
  const navigate = Route.useNavigate();
  const [midCycleOnly, setMidCycleOnly] = useState(false);
  const result = useQuery(
    quotaResetsQueryOptions(
      dataSource,
      midCycleOnly ? { ...QUOTA_RESET_SCOPE, midCycleOnly } : QUOTA_RESET_SCOPE,
    ),
  );
  return (
    <section aria-label="Reset history" className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-starlight-gold/22 bg-starlight-void/80 px-4 py-3 backdrop-blur-md">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <PageHeading icon={History} title="Reset history" />
          <span className="text-xs text-muted-foreground">Last 7 days</span>
        </div>
        <TimezoneSelect
          id="reset-timezone"
          timezone={timezone}
          onChange={(tz: string) => {
            void navigate({ to: "/quotas/resets", search: { tz }, resetScroll: false });
          }}
        />
      </div>
      {result.isError && result.data === undefined ? (
        <DashboardErrorNotice error={result.error} queryKeys={["quota-resets"]} />
      ) : (
        <>
          {result.isError && (
            <p role="status" className="mb-2 text-xs text-starlight-gold">
              Reset history refresh failed. Showing cached data.
            </p>
          )}
          <ResetHistory
            resets={result.data?.resets ?? []}
            timezone={timezone}
            midCycleOnly={midCycleOnly}
            onFilterChange={setMidCycleOnly}
            updating={result.isPending}
          />
        </>
      )}
    </section>
  );
}
