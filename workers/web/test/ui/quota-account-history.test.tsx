import type { QuotaHistoryResponse, QuotaHistorySeries } from "@bilan/shared";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { QuotasDashboard } from "@/pages/quotas";

afterEach(cleanup);

function history(points: QuotaHistorySeries["points"]): QuotaHistoryResponse {
  return {
    generated_at: "2026-11-10T12:05:00Z",
    available_windows: [{ source: "agy", account: "Google#1", windows: ["7d"] }],
    series: [
      {
        source: "agy",
        account: "Google#1",
        bucket_id: "Gemini Models",
        slot: "gemini-weekly",
        window_duration_mins: 10_080,
        points,
      },
    ],
    resets: [],
  };
}

function renderHistory(response: QuotaHistoryResponse) {
  render(
    <QuotasDashboard
      range="30d"
      timezone="UTC"
      activeWindow="7d"
      onWindowChange={vi.fn()}
      windowOptions={["7d"]}
      account="All"
      accounts={["Google#1"]}
      onAccountChange={vi.fn()}
      history={response}
      historyPending={false}
      historyError={false}
      weekly={undefined}
      showWeekly={false}
      weeklyPending={false}
      weeklyError={false}
      onRangeChange={vi.fn()}
      onTimezoneChange={vi.fn()}
    />,
  );
}

const point = (
  sampledAt: string,
  remaining: number | null,
): QuotaHistorySeries["points"][number] => ({
  sampled_at: sampledAt,
  remaining_percent: remaining,
  used_percent: remaining === null ? null : 100 - remaining,
  resets_at: null,
  status: "ok",
  reset_before: false,
});

it("labels the latest remaining reading with its sample time", () => {
  renderHistory(history([point("2026-11-10T09:00:00Z", 82), point("2026-11-10T12:00:00Z", 42)]));

  const badge = screen.getByText(/42% left/u);
  expect(badge.textContent).toContain("Nov 10, 12:00 PM");
});

it("omits the remaining badge when the latest sample is missing", () => {
  renderHistory(history([point("2026-11-10T09:00:00Z", 82), point("2026-11-10T12:00:00Z", null)]));

  expect(screen.queryByText(/left/u)).toBeNull();
});
