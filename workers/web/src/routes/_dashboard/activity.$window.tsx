import { createFileRoute, notFound } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { activityQueryOptions } from "../../query/dashboard";
import { displayTimezone } from "../../search";
import { DashboardErrorNotice, DashboardPending } from "../../shell/dashboard-shell";
import { Activity } from "../../pages/activity";
export const Route = createFileRoute("/_dashboard/activity/$window")({
  beforeLoad: ({ params: { window } }) => {
    if (!["today", "7d", "30d"].includes(window)) {
      // oxlint-disable-next-line typescript/only-throw-error -- TanStack Router control-flow signal
      throw notFound();
    }
  },
  loaderDeps: ({ search }) => ({
    timezone: displayTimezone(search),
    repo: search.repo,
    state: search.state,
  }),
  loader: async ({ context, params, deps }) => {
    await context.queryClient.ensureQueryData(
      activityQueryOptions(context.dataSource, { ...deps, window: params.window }),
    );
  },
  headers: () => ({ "Cache-Control": "private, no-store" }),
  pendingComponent: () => <DashboardPending label="Loading activity…" />,
  errorComponent: ({ error }) => <DashboardErrorNotice error={error} queryKeys={["activity"]} />,
  component: ActivityRoute,
});
function ActivityRoute() {
  const search = Route.useSearch(),
    navigate = Route.useNavigate(),
    { window } = Route.useParams();
  const { dataSource } = Route.useRouteContext();
  const { data, isError } = useSuspenseQuery({
    ...activityQueryOptions(dataSource, {
      timezone: displayTimezone(search),
      repo: search.repo,
      state: search.state,
      window,
    }),
    refetchInterval: 60_000,
  });
  return (
    <>
      {isError && <p role="alert">Refresh failed. Showing cached activity.</p>}
      <Activity
        data={data}
        repo={search.repo}
        state={search.state}
        changeState={(state) => {
          const next = { ...search };
          if (state) {
            next.state = state;
          } else {
            delete next.state;
          }
          void navigate({ search: next, resetScroll: false });
        }}
        changeWindow={(next) =>
          void navigate({ to: "/activity/$window", params: { window: next }, search })
        }
        changeTimezone={(tz) => void navigate({ search: { ...search, tz } })}
        changeRepo={(repo) => {
          const next = { ...search };
          if (repo) {
            next.repo = repo;
          } else {
            delete next.repo;
          }
          void navigate({ search: next });
        }}
      />
    </>
  );
}
