import type { UsageRangeResponse, UsageRangeWindow } from "@bilan/shared";
import { BarChart3, TriangleAlert } from "lucide-react";
import { useState } from "react";

import { PageHeading } from "../common/section-heading";
import { TimezoneSelect } from "../common/timezone-select";
import type { UsagePresentationResolver } from "../plugin-types";
import { SelectPills } from "../primitives/select-pills";
import { RANGE_WINDOW_OPTIONS, groupBreakdownRows, rangeBoundaryLabel } from "./helpers";
import type { NumberMode } from "./helpers";
import { RollingUsageSection } from "./range";
import { RollingBreakdown } from "./tables";

export function UsageSection({
  range = null,
  rangeWindow,
  timezone,
  rangeLoading = false,
  rangeUpdating = false,
  rangeError = null,
  onTimezoneChange,
  onWindowChange,
  presentations,
}: {
  range?: UsageRangeResponse | null;
  rangeWindow?: UsageRangeWindow;
  timezone: string;
  rangeLoading?: boolean;
  rangeUpdating?: boolean;
  rangeError?: string | null;
  onTimezoneChange: (timezone: string) => void;
  onWindowChange?: (window: UsageRangeWindow) => void;
  presentations?: UsagePresentationResolver | undefined;
}) {
  const [numberMode, setNumberMode] = useState<NumberMode>("compact");
  const attributionApproximate = range?.bucket_attribution === "approximate";
  const attributionNote = range?.bucket_attribution_note;

  return (
    <div className="min-w-0 space-y-4">
      <div className="space-y-2.5 rounded-2xl border border-starlight-gold/22 bg-starlight-void/80 px-4 py-3 backdrop-blur-md">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <PageHeading icon={BarChart3} title="Token usage" />
            {range ? (
              <span
                className="text-xs text-muted-foreground"
                title="Hour-based UTC bucket boundary; includes the current partial hour."
              >
                {rangeBoundaryLabel(range)}
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {rangeWindow && onWindowChange ? (
              <SelectPills
                label="Rolling usage window"
                values={RANGE_WINDOW_OPTIONS.map(({ value, shortLabel, label }) => ({
                  value,
                  label: shortLabel,
                  title: label,
                }))}
                current={rangeWindow}
                onChange={onWindowChange}
              />
            ) : null}

            <SelectPills
              label="Number format"
              values={[
                { value: "compact", label: "Compact" },
                { value: "exact", label: "Exact" },
              ]}
              current={numberMode}
              onChange={setNumberMode}
            />

            <TimezoneSelect id="usage-timezone" timezone={timezone} onChange={onTimezoneChange} />
          </div>
        </div>
      </div>

      {attributionApproximate ? (
        <div
          className="flex items-start gap-2.5 rounded-xl border border-amber-400/35 bg-amber-500/12 px-3.5 py-2.5 text-xs text-amber-200"
          role="status"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-300" aria-hidden="true" />
          <p className="leading-relaxed">
            <span className="font-semibold text-amber-100">Approximate bucket boundaries. </span>
            {attributionNote}
          </p>
        </div>
      ) : null}

      {rangeWindow && onWindowChange ? (
        <RollingUsageSection
          range={range}
          mode={numberMode}
          loading={rangeLoading}
          updating={rangeUpdating}
          error={rangeError}
          presentations={presentations}
        />
      ) : null}

      {range && (
        <RollingBreakdown
          groups={groupBreakdownRows(range.rows, presentations)}
          window={range.window}
          mode={numberMode}
          presentations={presentations}
        />
      )}
    </div>
  );
}
