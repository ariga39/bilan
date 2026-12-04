import type { QuotaHistorySeries, QuotaReset } from "@bilan/shared";
import { cleanup, render, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { RemainingChart } from "@bilan/ui";

interface TooltipProps {
  active?: boolean;
  payload?: Array<{ payload: unknown }>;
}

type TooltipContent = (props: TooltipProps) => ReactNode;

const captured = vi.hoisted(() => ({
  tooltips: [] as Array<TooltipContent>,
  referenceLines: [] as Array<{ x?: number }>,
}));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AreaChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Area: () => null,
  Bar: () => null,
  Cell: () => null,
  ComposedChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Line: () => null,
  ReferenceLine: (props: { x?: number }) => {
    captured.referenceLines.push(props);
    return null;
  },
  Tooltip: ({ content }: { content: TooltipContent }) => {
    captured.tooltips.push(content);
    return null;
  },
}));

afterEach(() => {
  cleanup();
  captured.tooltips.length = 0;
  captured.referenceLines.length = 0;
});

const sampledAt = "2026-12-03T12:00:00Z";
const resetsAt = "2026-12-10T12:00:00Z";
const reset: QuotaReset = {
  source: "agy",
  account: "Google#1",
  bucket_id: "Gemini Models",
  slot: "gemini-weekly",
  kind: "mid_cycle_reset",
  reset_scope: "partial",
  window_start: "2026-12-03T11:59:00Z",
  detected_at: sampledAt,
  before_remaining_percent: 48,
  after_remaining_percent: 58,
  before_resets_at: resetsAt,
  after_resets_at: resetsAt,
};

function series(windowDurationMins: number): QuotaHistorySeries {
  return {
    source: "agy",
    account: "Google#1",
    bucket_id: "Gemini Models",
    slot: windowDurationMins === 10_080 ? "gemini-weekly" : "five-hour",
    window_duration_mins: windowDurationMins,
    points: [
      {
        sampled_at: sampledAt,
        remaining_percent: 58,
        used_percent: 42,
        resets_at: resetsAt,
        status: "ok",
        reset_before: true,
      },
    ],
  };
}

function tooltipText(seriesWindow: number): string {
  render(
    <RemainingChart
      series={series(seriesWindow)}
      resets={[reset]}
      timezone="UTC"
      label="Google#1 · Gemini Models"
    />,
  );
  const content = captured.tooltips.at(-1);
  if (!content) {
    throw new Error("Missing remaining chart tooltip");
  }
  const point = {
    time: Date.parse(sampledAt),
    remaining: 58,
    resetsAt,
    event: reset,
  };
  const view = render(<>{content({ active: true, payload: [{ payload: point }] })}</>);
  return (
    within(view.container)
      .getByText(/remaining/u)
      .closest("div")?.textContent ?? ""
  );
}

it("keeps the 5h curve and gaps but hides reset markers and reset tooltip details", () => {
  const text = tooltipText(300);
  expect(text).toContain("58%");
  expect(text).toContain("remaining");
  expect(text).not.toContain("Next reset");
  expect(text).not.toContain("Mid-cycle");
  expect(captured.referenceLines).toEqual([]);
});

it("shows weekly reset markers and tooltip details inside the weekly window", () => {
  const text = tooltipText(10_080);
  expect(text).toContain("58%");
  expect(text).toContain("Next reset");
  expect(text).toContain("Mid-cycle refill");
  expect(captured.referenceLines).toEqual([expect.objectContaining({ x: Date.parse(sampledAt) })]);
});
