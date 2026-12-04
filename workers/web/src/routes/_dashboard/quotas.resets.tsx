import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { AlertTriangle, History } from "lucide-react";
import { useState } from "react";

import { PageHeading, TimezoneSelect } from "@bilan/ui";

import { DashboardErrorNotice } from "@/shell/dashboard-shell";
import { ResetHistory } from "@/pages/quotas";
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
            <div
              role="status"
              className="flex items-center gap-2 rounded-xl border border-amber-400/35 bg-amber-500/12 px-3.5 py-2.5 text-xs text-amber-200"
            >
              <AlertTriangle className="size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
              <span>Reset history refresh failed. Showing cached data.</span>
            </div>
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
