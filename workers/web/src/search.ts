import {
  DEFAULT_TIMEZONE,
  currentMonthInTimeZone,
  isUsageRangeWindow,
  isValidTimeZone,
} from "@bilan/shared";
import type { QuotaSource, UsageRangeWindow } from "@bilan/shared";

export type DashboardView = "overview" | "usage" | "quotas";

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

export const QUOTA_PLATFORMS = [
  { slug: "google", source: "agy", label: "Google" },
  { slug: "chatgpt", source: "codex", label: "ChatGPT" },
  { slug: "opencode", source: "opencode", label: "OpenCode Go" },
] as const satisfies ReadonlyArray<{ slug: string; source: QuotaSource; label: string }>;

export function quotaPlatform(slug: string | undefined) {
  return QUOTA_PLATFORMS.find((platform) => platform.slug === slug);
}

export function usageHref(search: TimezoneSearch, window: UsageRangeWindow = "24h"): string {
  return `/usage/${window}${search.tz ? "?tz=" + encodeURIComponent(search.tz) : ""}`;
}
