import {
  DEFAULT_TIMEZONE,
  currentMonthInTimeZone,
  isQuotaRange,
  isUsageRangeWindow,
  isValidMonth,
  isValidTimeZone,
} from "@bilan/shared";
import type { QuotaRange, UsageRangeWindow } from "@bilan/shared";
import { z } from "zod";

export type DashboardView = "overview" | "usage" | "quotas";

export interface DashboardSearch {
  tz: string;
  month: string;
  range?: UsageRangeWindow | undefined;
}

/** The overview route keeps `view` only to resolve legacy `/?view=usage` links. */
export interface OverviewSearch extends DashboardSearch {
  view?: "usage";
}

const rawSearchSchema = z.object({
  view: z.string().optional(),
  tz: z.string().optional(),
  month: z.string().optional(),
  range: z.string().optional(),
});

type RawSearch = z.infer<typeof rawSearchSchema>;

function normalizeSearch(raw: RawSearch): DashboardSearch {
  const tz = raw.tz !== undefined && isValidTimeZone(raw.tz) ? raw.tz : DEFAULT_TIMEZONE;
  const month =
    raw.month !== undefined && isValidMonth(raw.month)
      ? raw.month
      : currentMonthInTimeZone(new Date(), tz);
  const range = isUsageRangeWindow(raw.range) ? raw.range : undefined;
  return range === undefined ? { tz, month } : { tz, month, range };
}

export function validateDashboardSearch(search: unknown): DashboardSearch {
  return normalizeSearch(rawSearchSchema.parse(search));
}

export function validateOverviewSearch(search: unknown): OverviewSearch {
  const raw = rawSearchSchema.parse(search);
  const normalized = normalizeSearch(raw);
  return raw.view === "usage" ? { ...normalized, view: "usage" } : normalized;
}

export function usageSearch(search: Pick<DashboardSearch, "tz" | "range">) {
  return { tz: search.tz, range: search.range ?? "24h" };
}

export function usageHref(search: Pick<DashboardSearch, "tz" | "range">): string {
  return `/usage?${new URLSearchParams(usageSearch(search))}`;
}

export interface QuotasSearch {
  tz: string;
  range: QuotaRange;
}

export function validateQuotasSearch(search: unknown): QuotasSearch {
  const { tz, range } = rawSearchSchema.parse(search);
  return {
    tz: tz !== undefined && isValidTimeZone(tz) ? tz : DEFAULT_TIMEZONE,
    range: isQuotaRange(range) ? range : "30d",
  };
}
