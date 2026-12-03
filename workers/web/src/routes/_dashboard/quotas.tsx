import { Link, Outlet, createFileRoute, useMatches } from "@tanstack/react-router";

import {
  PILL_BUTTON_ACTIVE,
  PILL_BUTTON_BASE,
  PILL_BUTTON_IDLE,
  PILL_GROUP_CLASS,
} from "../../client/components/usage-section";
import { cn } from "../../client/lib/utils";
import { QUOTA_PLATFORMS } from "../../search";

export const Route = createFileRoute("/_dashboard/quotas")({
  headers: () => ({ "Cache-Control": "private, no-store" }),
  component: QuotaLayout,
});

function QuotaLayout() {
  const search = Route.useSearch();
  const pathname = useMatches({ select: (matches) => matches.at(-1)?.pathname ?? "" });
  const active = pathname.split("/")[2];
  return (
    <>
      <nav
        aria-label="Quota views"
        className={cn(PILL_GROUP_CLASS, "h-auto min-h-8 w-fit flex-wrap")}
      >
        {QUOTA_PLATFORMS.map(({ slug, label }) => (
          <Link
            key={slug}
            to="/quotas/$source"
            params={{ source: slug }}
            search={search}
            preload={false}
            aria-current={active === slug ? "page" : undefined}
            className={cn(
              PILL_BUTTON_BASE,
              active === slug ? PILL_BUTTON_ACTIVE : PILL_BUTTON_IDLE,
            )}
          >
            {label}
          </Link>
        ))}
        <Link
          to="/quotas/resets"
          search={search}
          preload={false}
          aria-current={active === "resets" ? "page" : undefined}
          className={cn(
            PILL_BUTTON_BASE,
            active === "resets" ? PILL_BUTTON_ACTIVE : PILL_BUTTON_IDLE,
          )}
        >
          Resets
        </Link>
      </nav>
      <Outlet />
    </>
  );
}
