import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { History } from "lucide-react";
import { useState } from "react";

import { DashboardErrorNotice, SectionLabel } from "@/components/dashboard-shell";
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
    <section aria-label="Reset history">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="flex-1">
          <SectionLabel icon={History} title="Reset history" meta="Last 7 days" />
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
