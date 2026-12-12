import {
  DEFAULT_TIMEZONE,
  currentMonthInTimeZone,
  isUsageRangeWindow,
  isValidTimeZone,
} from "@bilan/shared";
import type { UsageRangeWindow } from "@bilan/shared";

import { quotaTabDescriptors } from "./client-plugins";
import type { QuotaSource } from "./plugins";

export type DashboardView = "overview" | "activity" | "usage" | "quotas";

export interface TimezoneSearch {
  tz?: string;
}

export function validateTimezoneSearch(search: unknown): TimezoneSearch {
  const tz =
    typeof search === "object" && search !== null && "tz" in search ? search.tz : undefined;
  return typeof tz === "string" && isValidTimeZone(tz) ? { tz } : {};
}

export function displayTimezone(search: TimezoneSearch): string {
  return search.tz ?? DEFAULT_TIMEZONE;
}

export function overviewInput(search: TimezoneSearch) {
  const timezone = displayTimezone(search);
  return { timezone, month: currentMonthInTimeZone(new Date(), timezone) };
}

export function legacyUsageWindow(search: URLSearchParams): UsageRangeWindow {
  const range = search.get("range");
  return isUsageRangeWindow(range) ? range : "24h";
}

export const QUOTA_PLATFORMS = quotaTabDescriptors().map((descriptor) => ({
  slug: descriptor.plugin.slug,
  source: descriptor.plugin.id,
  label: descriptor.quotas.tabLabel,
})) satisfies ReadonlyArray<{ slug: string; source: QuotaSource; label: string }>;

export function usageHref(search: TimezoneSearch, window: UsageRangeWindow = "24h"): string {
  return `/usage/${window}${search.tz ? "?tz=" + encodeURIComponent(search.tz) : ""}`;
}
