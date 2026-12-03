import { isQuotaRange } from "@bilan/shared";
import { createFileRoute, notFound } from "@tanstack/react-router";

import { DashboardErrorNotice } from "@/components/dashboard-shell";
import { loadQuotaPlatform } from "../../query/dashboard";

export const Route = createFileRoute("/_dashboard/quotas/$source/$range")({
  beforeLoad: ({ params }) => {
    if (!isQuotaRange(params.range)) {
      // oxlint-disable-next-line typescript/only-throw-error -- TanStack Router control-flow signal
      throw notFound();
    }
    return { range: params.range };
  },
  loader: ({ context }) => loadQuotaPlatform(context, context.platform.source, context.range),
  errorComponent: ({ error }) => (
    <DashboardErrorNotice error={error} queryKeys={["quota-history", "quota-weekly-value"]} />
  ),
});
