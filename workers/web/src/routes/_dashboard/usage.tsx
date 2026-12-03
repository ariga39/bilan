import { createFileRoute, redirect } from "@tanstack/react-router";

import { legacyUsageWindow, validateTimezoneSearch } from "../../search";

export const Route = createFileRoute("/_dashboard/usage")({
  beforeLoad: ({ location, search }) => {
    if (location.pathname === "/usage" || location.pathname === "/usage/") {
      // oxlint-disable-next-line typescript/only-throw-error -- TanStack Router control-flow signal
      throw redirect({
        to: "/usage/$window",
        params: { window: legacyUsageWindow(new URLSearchParams(location.searchStr)) },
        search: validateTimezoneSearch({ tz: search.tz }),
        replace: true,
      });
    }
  },
});
