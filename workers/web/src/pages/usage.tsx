import type { UsageRangeResponse, UsageRangeWindow } from "@bilan/shared";
import { UsageSection } from "@bilan/ui";

import { usagePresentation } from "../client-plugins";
import { visibleUsageAccounts } from "./usage-accounts";

export function UsageDashboard({
  window,
  timezone,
  range,
  rangeLoading,
  rangeUpdating,
  rangeError,
  refreshError,
  onTimezoneChange,
  onWindowChange,
}: {
  window: UsageRangeWindow;
  timezone: string;
  range: UsageRangeResponse | null;
  rangeLoading: boolean;
  rangeUpdating: boolean;
  rangeError: string | null;
  refreshError: string | null;
  onTimezoneChange: (timezone: string) => void;
  onWindowChange: (window: UsageRangeWindow) => void;
}) {
  const visibleRange =
    range === null
      ? null
      : {
          ...range,
          rows: visibleUsageAccounts(range.rows),
          series: visibleUsageAccounts(range.series),
        };
  return (
    <>
      {refreshError ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
        >
          {refreshError}
        </div>
      ) : null}
      <UsageSection
        range={visibleRange}
        rangeWindow={window}
        timezone={timezone}
        rangeLoading={rangeLoading}
        rangeUpdating={rangeUpdating}
        rangeError={rangeError}
        onTimezoneChange={onTimezoneChange}
        onWindowChange={onWindowChange}
        presentations={usagePresentation}
      />
    </>
  );
}
