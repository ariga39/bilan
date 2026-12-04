import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { OverviewDashboard } from "@/pages/overview";
import { UsageDashboard } from "@/pages/usage";
import { buildPopulatedOverview, buildPopulatedRange, FIXTURE_MONTH } from "@/stories/fixtures";

afterEach(cleanup);

function agyUsageRows() {
  const overview = buildPopulatedOverview("UTC", FIXTURE_MONTH);
  const template = overview.usage.rows[0];
  if (!template) {
    throw new Error("Missing usage row fixture");
  }
  return [
    { ...template, source: "agy", account: "Google#1", unit_count: 1 },
    { ...template, source: "agy", account: null, unit_count: 2 },
  ];
}

it("keeps the anonymous AGY usage group out of the rolling usage cards and table", () => {
  const base = buildPopulatedRange("UTC", "24h");
  const seriesTemplate = base.series[0];
  const rowTemplate = base.rows[0];
  if (!seriesTemplate || !rowTemplate) {
    throw new Error("Missing usage range fixture");
  }
  const visible = { ...seriesTemplate, source: "agy", account: "Google#1" };
  const anonymous = { ...seriesTemplate, source: "agy", account: null };
  const rows = [
    { ...rowTemplate, source: "agy", account: "Google#1", unit_count: 1 },
    { ...rowTemplate, source: "agy", account: null, unit_count: 2 },
  ];

  render(
    <UsageDashboard
      window="24h"
      timezone="UTC"
      range={{ ...base, series: [anonymous, visible], rows }}
      rangeLoading={false}
      rangeUpdating={false}
      rangeError={null}
      refreshError={null}
      onTimezoneChange={vi.fn()}
      onWindowChange={vi.fn()}
    />,
  );

  expect(screen.getAllByText(/AGY · Google#1/u).length).toBeGreaterThan(0);
  expect(screen.queryByText("AGY", { exact: true })).toBeNull();
});

it("keeps the anonymous AGY usage group out of the overview summary", () => {
  const overview = buildPopulatedOverview("UTC", FIXTURE_MONTH);
  overview.usage = { ...overview.usage, rows: agyUsageRows() };

  render(
    <OverviewDashboard
      search={{ tz: "UTC" }}
      overview={overview}
      histories={{}}
      onOpenUsage={vi.fn()}
    />,
  );

  expect(screen.getAllByText(/AGY · Google#1/u).length).toBeGreaterThan(0);
  expect(screen.queryByText("AGY", { exact: true })).toBeNull();
});
