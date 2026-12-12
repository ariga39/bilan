import { createFileRoute, redirect } from "@tanstack/react-router";
export const Route = createFileRoute("/_dashboard/activity")({
  validateSearch: (s: { repo?: unknown }): { repo?: string } =>
    typeof s.repo === "string" && s.repo ? { repo: s.repo } : {},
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
