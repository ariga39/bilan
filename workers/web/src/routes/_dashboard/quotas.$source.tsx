import { isQuotaRange, isWeeklyQuotaSource } from "@bilan/shared";
import type { QuotaHistoryWindow, QuotaRange, QuotaSource } from "@bilan/shared";
import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { createFileRoute, notFound, useMatches } from "@tanstack/react-router";
import { useState } from "react";

import { DashboardErrorNotice, DashboardPending } from "@/components/dashboard-shell";
import { QuotasDashboard } from "@/quotas";
import {
  DEFAULT_QUOTA_RANGE,
  loadQuotaPlatform,
  quotaHistoryQueryOptions,
  weeklyQuotaQueryOptions,
} from "../../query/dashboard";
import { displayTimezone, quotaPlatform } from "../../search";

export const Route = createFileRoute("/_dashboard/quotas/$source")({
  beforeLoad: ({ params }) => {
    const platform = quotaPlatform(params.source);
    if (!platform) {
      // oxlint-disable-next-line typescript/only-throw-error -- TanStack Router control-flow signal
      throw notFound();
    }
    return { platform };
  },
  loader: ({ context, location }) => {
    // The nested range route loads its own range instead of also loading 30d.
    if (location.pathname.split("/").filter(Boolean).length === 2) {
      return loadQuotaPlatform(context, context.platform.source, DEFAULT_QUOTA_RANGE);
    }
  },
  errorComponent: ({ error }) => (
    <DashboardErrorNotice error={error} queryKeys={["quota-history", "quota-weekly-value"]} />
  ),
  component: QuotaSourceRoute,
});

function QuotaSourceRoute() {
  const { platform } = Route.useRouteContext();
  const pathRange = useMatches({
    select: (matches) => {
      const params = matches.at(-1)?.params;
      return params && "range" in params ? params.range : undefined;
    },
  });
  const range = isQuotaRange(pathRange) ? pathRange : undefined;
  return <QuotaPlatform key={platform.source} source={platform.source} range={range} />;
}

function QuotaPlatform({
  source,
  range: pathRange,
}: {
  source: QuotaSource;
  range: QuotaRange | undefined;
}) {
  const range = pathRange ?? DEFAULT_QUOTA_RANGE;
  const search = Route.useSearch();
  const { dataSource, platform } = Route.useRouteContext();
  const navigate = Route.useNavigate();
  const [activeWindow, setActiveWindow] = useState<QuotaHistoryWindow>("7d");
  const extraWindow = activeWindow === "monthly" ? "monthly" : "rolling";
  const primary = useQuery({
    ...quotaHistoryQueryOptions(dataSource, { source, range, window: "7d" }),
    placeholderData: keepPreviousData,
  });
  const short = useQuery({
    ...quotaHistoryQueryOptions(dataSource, { source, range, window: "5h" }),
    enabled: activeWindow === "5h",
    placeholderData: keepPreviousData,
  });
  const extra = useQuery({
    ...quotaHistoryQueryOptions(dataSource, { source, range, window: extraWindow }),
    enabled: activeWindow === "monthly" || activeWindow === "rolling",
    placeholderData: (previous, query) =>
      query?.queryKey[3] === extraWindow ? keepPreviousData(previous) : undefined,
  });
  const weeklyQueries: Array<ReturnType<typeof weeklyQuotaQueryOptions>> = isWeeklyQuotaSource(
    source,
  )
    ? [weeklyQuotaQueryOptions(dataSource, { source, weeks: 12 })]
    : [];
  const [weekly] = useQueries({ queries: weeklyQueries });
  const history = activeWindow === "7d" ? primary : activeWindow === "5h" ? short : extra;

  if (primary.data === undefined) {
    if (primary.isError) {
      return <DashboardErrorNotice error={primary.error} queryKeys={["quota-history"]} />;
    }
    return <DashboardPending label="Loading quotas…" />;
  }

  return (
    <QuotasDashboard
      range={range}
      timezone={displayTimezone(search)}
      activeWindow={activeWindow}
      onWindowChange={setActiveWindow}
      history={history.data}
      availableWindows={primary.data.available_windows}
      historyPending={history.isPending}
      historyError={history.isError}
      weekly={weekly?.data}
      showWeekly={isWeeklyQuotaSource(source)}
      weeklyPending={weekly?.isPending ?? false}
      weeklyError={weekly?.isError ?? false}
      onRangeChange={(next: QuotaRange) => {
        void navigate({
          to: "/quotas/$source/$range",
          params: { source: platform.slug, range: next },
          search,
          resetScroll: false,
        });
      }}
      onTimezoneChange={(tz: string) => {
        if (pathRange === undefined) {
          void navigate({
            to: "/quotas/$source",
            params: { source: platform.slug },
            search: { tz },
            resetScroll: false,
          });
        } else {
          void navigate({
            to: "/quotas/$source/$range",
            params: { source: platform.slug, range },
            search: { tz },
            resetScroll: false,
          });
        }
      }}
    />
  );
}
