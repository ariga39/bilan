import type { WeeklyQuotaInterval } from "@bilan/shared";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { WeeklyValueChart } from "@bilan/ui";

interface ChartDatum {
  observed_bar_usd: number | null;
  projected_bar_usd: number | null;
}

const captured = vi.hoisted(() => ({
  data: [] as Array<Array<ChartDatum>>,
}));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  BarChart: ({ data }: { data?: Array<ChartDatum> }) => {
    captured.data.push(data ?? []);
    return null;
  },
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  Bar: () => null,
  Cell: () => null,
  ReferenceLine: () => null,
  Area: () => null,
  AreaChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

afterEach(() => {
  cleanup();
  captured.data.length = 0;
});

function interval(overrides: Partial<WeeklyQuotaInterval>): WeeklyQuotaInterval {
  return {
    started_at: "2026-12-03T00:00:00Z",
    ended_at: "2026-12-03T01:00:00Z",
    latest_resets_at: null,
    in_progress: false,
    used_percent: 3,
    started_by_reset: null,
    observed_usd: null,
    implied_weekly_usd: null,
    projection_basis_started_at: null,
    projection_basis_ended_at: null,
    projection_basis_percent: 3,
    projection_source: "cycle",
    projection_complete: true,
    priced_ratio: null,
    top_models: [],
    unpriced_models: [],
    status: "insufficient_sample",
    ...overrides,
  };
}

it("keeps observed bars when the projection is unavailable and preserves missing observations", () => {
  render(
    <WeeklyValueChart
      intervals={[
        interval({ observed_usd: 4 }),
        interval({ implied_weekly_usd: 10, status: "ok" }),
        interval({ observed_usd: 4, implied_weekly_usd: 10, status: "ok" }),
      ]}
      timezone="UTC"
      label="fixture"
    />,
  );

  const data = captured.data.at(-1) ?? [];
  expect(data[0]).toMatchObject({ observed_bar_usd: 4, projected_bar_usd: null });
  expect(data[1]).toMatchObject({ observed_bar_usd: null, projected_bar_usd: null });
  expect(data[2]).toMatchObject({ observed_bar_usd: 4, projected_bar_usd: 6 });
});
