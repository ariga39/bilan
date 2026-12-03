import { createFileRoute, redirect } from "@tanstack/react-router";

import { validateTimezoneSearch } from "../../search";

export const Route = createFileRoute("/_dashboard/quotas/")({
  beforeLoad: ({ search }) => {
    // oxlint-disable-next-line typescript/only-throw-error -- TanStack Router control-flow signal
    throw redirect({
      to: "/quotas/$source",
      params: { source: "google" },
      search: validateTimezoneSearch({ tz: search.tz }),
      replace: true,
    });
  },
});
