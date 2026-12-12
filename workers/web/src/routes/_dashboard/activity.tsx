import { createFileRoute, redirect } from "@tanstack/react-router";
import { isPRStateFilter } from "@bilan/shared";
import type { PRStateFilter } from "@bilan/shared";
interface ActivitySearch {
  repo?: string;
  state?: PRStateFilter;
}
export const Route = createFileRoute("/_dashboard/activity")({
  validateSearch: (s: { repo?: unknown; state?: unknown }) => {
    const search: ActivitySearch = {};
    if (typeof s.repo === "string" && s.repo) {
      search.repo = s.repo;
    }
    if (isPRStateFilter(s.state)) {
      search.state = s.state;
    }
    return search;
  },
  beforeLoad: ({ location, search }) => {
    if (location.pathname.replace(/\/$/u, "") === "/activity") {
      // oxlint-disable-next-line typescript/only-throw-error -- TanStack Router control-flow signal
      throw redirect({
        to: "/activity/$window",
        params: { window: "today" },
        search,
        replace: true,
      });
    }
  },
});
