import type { UsageRangeResponse, UsageRangeWindow } from "@bilan/shared";
import { BarChart3, TriangleAlert } from "lucide-react";
import { useState } from "react";

import { RANGE_WINDOW_OPTIONS, rangeBoundaryLabel } from "@/lib/usage";
import type { NumberMode } from "@/lib/usage-summary";
import { groupBreakdownRows } from "@/lib/usage-summary";
import { cn } from "@/lib/utils";

import { TimezoneSelect } from "./timezone-select";
import { RollingUsageSection } from "./usage-range";
import { RollingBreakdown } from "./usage-tables";

export const PILL_GROUP_CLASS =
  "inline-flex h-8 items-center rounded-full border border-starlight-gold/30 bg-starlight-night/90 p-0.5 text-xs";

export const PILL_BUTTON_BASE =
  "rounded-full px-2.5 py-0.5 text-xs transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export const PILL_BUTTON_ACTIVE =
  "bg-gradient-to-r from-starlight-rose to-starlight-violet font-medium text-white shadow-[0_0_12px_rgba(244,114,182,0.45)]";

export const PILL_BUTTON_IDLE = "text-muted-foreground hover:text-foreground";

export function UsageSection({
  range = null,
  rangeWindow,
  timezone,
  rangeLoading = false,
  rangeUpdating = false,
  rangeError = null,
  onTimezoneChange,
  onWindowChange,
}: {
  range?: UsageRangeResponse | null;
  rangeWindow?: UsageRangeWindow;
  timezone: string;
  rangeLoading?: boolean;
  rangeUpdating?: boolean;
  rangeError?: string | null;
  onTimezoneChange: (timezone: string) => void;
  onWindowChange?: (window: UsageRangeWindow) => void;
}) {
  const [numberMode, setNumberMode] = useState<NumberMode>("compact");
  const attributionApproximate = range?.bucket_attribution === "approximate";
  const attributionNote = range?.bucket_attribution_note;

  return (
    <div className="min-w-0 space-y-4">
      <div className="space-y-2.5 rounded-2xl border border-starlight-gold/22 bg-starlight-void/80 px-4 py-3 backdrop-blur-md">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <h2
              style={{ fontFamily: "var(--font-display)" }}
              className="flex items-center gap-2 text-sm font-semibold tracking-[0.1em] text-starlight-parchment sm:text-base"
            >
              <span className="flex size-6 items-center justify-center rounded-full border border-pink-300/40 bg-pink-400/15 text-pink-200">
                <BarChart3 className="size-3.5" aria-hidden="true" />
              </span>
              Token usage
            </h2>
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
              <div role="group" aria-label="Rolling usage window" className={PILL_GROUP_CLASS}>
                {RANGE_WINDOW_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={rangeWindow === option.value}
                    title={option.label}
                    className={cn(
                      PILL_BUTTON_BASE,
                      rangeWindow === option.value ? PILL_BUTTON_ACTIVE : PILL_BUTTON_IDLE,
                    )}
                    onClick={() => {
                      onWindowChange(option.value);
                    }}
                  >
                    {option.shortLabel}
                  </button>
                ))}
              </div>
            ) : null}

            <div role="group" aria-label="Number format" className={PILL_GROUP_CLASS}>
              <button
                type="button"
                aria-pressed={numberMode === "compact"}
                className={cn(
                  PILL_BUTTON_BASE,
                  numberMode === "compact" ? PILL_BUTTON_ACTIVE : PILL_BUTTON_IDLE,
                )}
                onClick={() => {
                  setNumberMode("compact");
                }}
              >
                Compact
              </button>
              <button
                type="button"
                aria-pressed={numberMode === "exact"}
                className={cn(
                  PILL_BUTTON_BASE,
                  numberMode === "exact" ? PILL_BUTTON_ACTIVE : PILL_BUTTON_IDLE,
                )}
                onClick={() => {
                  setNumberMode("exact");
                }}
              >
                Exact
              </button>
            </div>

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
        />
      ) : null}

      {range && (
        <RollingBreakdown
          groups={groupBreakdownRows(range.rows)}
          window={range.window}
          mode={numberMode}
        />
      )}
    </div>
  );
}
