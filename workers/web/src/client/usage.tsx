import type { UsageRangeResponse, UsageRangeWindow } from "@bilan/shared";
import { UsageSection } from "@bilan/ui";

import { usagePresentation } from "@/plugins/subscriptions-meta";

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
        range={range}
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
