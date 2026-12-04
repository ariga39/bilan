import { Link, Outlet, createFileRoute, useMatches } from "@tanstack/react-router";

import { SelectPill, SelectPillGroup } from "@bilan/ui";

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
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SelectPillGroup as="nav" label="Quota views">
          {QUOTA_PLATFORMS.map(({ slug, label }) => (
            <SelectPill key={slug} selected={active === slug} asChild>
              <Link
                to="/quotas/$source"
                params={{ source: slug }}
                search={search}
                preload={false}
                aria-current={active === slug ? "page" : undefined}
              >
                {label}
              </Link>
            </SelectPill>
          ))}
          <SelectPill selected={active === "resets"} asChild>
            <Link
              to="/quotas/resets"
              search={search}
              preload={false}
              aria-current={active === "resets" ? "page" : undefined}
            >
              Resets
            </Link>
          </SelectPill>
        </SelectPillGroup>
      </div>
      <Outlet />
    </div>
  );
}
