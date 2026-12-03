import type { UsageRangeResponse } from "@bilan/shared";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RollingUsageSection } from "@bilan/ui";

import { usagePresentation } from "@/plugins/subscriptions-meta";
import { buildPopulatedRange } from "@/stories/fixtures";

interface CapturedBar {
  dataKey?: unknown;
}

interface CapturedArea {
  dataKey?: unknown;
}

interface CapturedChartData {
  kind: "bar" | "area";
  data: Array<{ label: string; requests: number | null; cacheHitRate: number | null }> | undefined;
}

const captured = vi.hoisted(() => ({
  charts: [] as Array<CapturedChartData>,
  bars: [] as Array<CapturedBar>,
  areas: [] as Array<CapturedArea>,
}));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  BarChart: ({ data, children }: { data?: CapturedChartData["data"]; children: ReactNode }) => {
    captured.charts.push({ kind: "bar", data });
    return <div>{children}</div>;
  },
  AreaChart: ({ data, children }: { data?: CapturedChartData["data"]; children: ReactNode }) => {
    captured.charts.push({ kind: "area", data });
    return <div>{children}</div>;
  },
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: ({
    formatter,
  }: {
    formatter: (
      value: number,
      name: string,
      entry: { payload: { priced: number; requests: number } },
    ) => [string, string];
  }) => {
    const [label, title] = formatter(17, "value", { payload: { priced: 2, requests: 3 } });
    return title === "Est. API value" ? <span>{label}</span> : null;
  },
  Bar: (props: CapturedBar) => {
    captured.bars.push(props);
    return null;
  },
  Area: (props: CapturedArea) => {
    captured.areas.push(props);
    return null;
  },
}));

afterEach(() => {
  cleanup();
  captured.charts.length = 0;
  captured.bars.length = 0;
  captured.areas.length = 0;
});

describe("rolling usage charts", () => {
  it("renders volume metrics as bar charts and cache hit rate as an area chart while preserving null gaps", () => {
    const base = buildPopulatedRange("Asia/Shanghai", "7d");
    const codex = base.series[0]!;
    const sparse: UsageRangeResponse = {
      ...base,
      series: [
        {
          ...codex,
          points: codex.points.slice(0, 2),
        },
      ],
    };

    render(<RollingUsageSection range={sparse} mode="compact" presentations={usagePresentation} />);

    expect(captured.bars.map((bar) => bar.dataKey)).toEqual([
      "value",
      "requests",
      "input",
      "output",
    ]);
    expect(captured.areas.map((area) => area.dataKey)).toEqual(["cacheHitRate"]);

    const requestChart = captured.charts.find(
      (chart) => chart.kind === "bar" && chart.data?.some((point) => point.requests !== null),
    );
    expect(screen.getByText("$17 subtotal")).toBeTruthy();
    expect(requestChart?.data).toBeDefined();
    expect(requestChart?.data?.length).toBeGreaterThan(2);
    expect(requestChart?.data?.some((point) => point.requests === null)).toBe(true);
    expect(requestChart?.data?.filter((point) => point.requests !== null)).toHaveLength(2);
  });

  it("renders only the step volume chart when a series reports no token or cache metrics", () => {
    const base = buildPopulatedRange("Asia/Shanghai", "24h");
    const template = base.series[0]!;
    const stepOnly: UsageRangeResponse = {
      ...base,
      rows: [],
      series: [
        {
          ...template,
          source: "agy",
          account: "agy-main",
          accounting_basis: "agy-step-v1",
          unit_kind: "step",
          totals: {
            ...template.totals,
            unit_count: 14,
            input_tokens: null,
            input_counted: 0,
            cached_tokens: null,
            cached_counted: 0,
            uncached_tokens: null,
            uncached_counted: 0,
            cache_write_tokens: null,
            cache_write_counted: 0,
            output_tokens: null,
            output_counted: 0,
            reasoning_tokens: null,
            reasoning_counted: 0,
            cache_hit_rate: null,
          },
          points: template.points.slice(0, 2).map((point) => ({
            ...point,
            valuation: undefined,
            unit_count: 7,
            input_tokens: null,
            input_counted: 0,
            cached_tokens: null,
            cached_counted: 0,
            uncached_tokens: null,
            uncached_counted: 0,
            cache_write_tokens: null,
            cache_write_counted: 0,
            output_tokens: null,
            output_counted: 0,
            reasoning_tokens: null,
            reasoning_counted: 0,
            cache_hit_rate: null,
          })),
        },
      ],
    };

    render(
      <RollingUsageSection range={stepOnly} mode="compact" presentations={usagePresentation} />,
    );

    expect(captured.bars.map((bar) => bar.dataKey)).toEqual(["requests"]);
    expect(captured.areas).toHaveLength(0);
  });
});
