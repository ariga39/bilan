import { isQuotaRange, QUOTA_HISTORY_WINDOWS } from "@bilan/shared";
import type { QuotaHistoryWindow, QuotaRange } from "@bilan/shared";
import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { createFileRoute, notFound, useMatches } from "@tanstack/react-router";
import { useState } from "react";

import { DashboardErrorNotice, DashboardPending } from "@/shell/dashboard-shell";
import { QuotasDashboard } from "@/pages/quotas";
import { isQuotaSource, isWeeklyQuotaSource, subscriptionPluginBySlug } from "../../plugins";
import type { QuotaSource } from "../../plugins";
import {
  DEFAULT_QUOTA_RANGE,
  loadQuotaPlatform,
  quotaHistoryQueryOptions,
  weeklyQuotaQueryOptions,
} from "../../query/dashboard";
import { displayTimezone } from "../../search";

export const Route = createFileRoute("/_dashboard/quotas/$source")({
  beforeLoad: ({ params }) => {
    const plugin = subscriptionPluginBySlug(params.source);
    if (!plugin || !isQuotaSource(plugin.id)) {
      // oxlint-disable-next-line typescript/only-throw-error -- TanStack Router control-flow signal
      throw notFound();
    }
    return { platform: { source: plugin.id, slug: plugin.slug } };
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
  const [selectedAccount, setSelectedAccount] = useState("All");
  const [requestedWindow, setRequestedWindow] = useState<QuotaHistoryWindow>();
  const primary = useQuery({
    ...quotaHistoryQueryOptions(dataSource, { source, range, window: "7d" }),
    placeholderData: keepPreviousData,
  });
  const weeklyQueries: Array<ReturnType<typeof weeklyQuotaQueryOptions>> = isWeeklyQuotaSource(
    source,
  )
    ? [weeklyQuotaQueryOptions(dataSource, { source, weeks: 12 })]
    : [];
  const [weekly] = useQueries({ queries: weeklyQueries });
  const availableWindows = primary.data?.available_windows ?? [];
  const accounts = [
    ...new Set([...(weekly?.data?.series ?? []), ...availableWindows].map((item) => item.account)),
  ].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const account = accounts.includes(selectedAccount) ? selectedAccount : "All";
  const windowOptions = QUOTA_HISTORY_WINDOWS.filter((window) =>
    availableWindows.some(
      (item) => (account === "All" || item.account === account) && item.windows.includes(window),
    ),
  );
  const activeWindow =
    requestedWindow !== undefined && windowOptions.includes(requestedWindow)
      ? requestedWindow
      : windowOptions.find((window) => window !== "5h");
  const extraWindow = activeWindow === "monthly" ? "monthly" : "rolling";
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
  const history =
    activeWindow === "7d"
      ? primary
      : activeWindow === "5h"
        ? short
        : activeWindow
          ? extra
          : undefined;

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
      onWindowChange={setRequestedWindow}
      windowOptions={windowOptions}
      account={account}
      accounts={accounts}
      onAccountChange={setSelectedAccount}
      history={history?.data}
      historyPending={history?.isPending ?? false}
      historyError={history?.isError ?? false}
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
