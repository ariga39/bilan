import type { Meta, StoryObj } from "@storybook/react-vite";

import { RemainingChart, WeeklyValueChart } from "@bilan/ui";

import { quotaHistoryFixture, weeklyQuotaFixture } from "../quota-fixtures";

const meta = {
  title: "UI/Quota/QuotaCharts",
  parameters: { layout: "padded" },
  excludeStories: ["WeeklyValueCharts"],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const history = quotaHistoryFixture({ source: "agy", range: "30d", window: "7d" }, "multi-account");

export const Remaining: Story = {
  render: () => (
    <div className="max-w-5xl space-y-4">
      {history.series.map((series) => {
        const resets = history.resets.filter(
          (reset) =>
            reset.source === series.source &&
            reset.account === series.account &&
            reset.bucket_id === series.bucket_id &&
            reset.slot === series.slot,
        );
        return (
          <div key={`${series.account}-${series.bucket_id}-${series.slot}`} className="space-y-1">
            <h3 className="text-sm font-semibold text-starlight-parchment">{series.account}</h3>
            <RemainingChart
              series={series}
              resets={resets}
              timezone="UTC"
              label={`${series.account} · ${series.bucket_id} · 7d`}
            />
          </div>
        );
      })}
    </div>
  ),
};

export const RemainingNonWeekly: Story = {
  render: () => {
    const short = quotaHistoryFixture(
      { source: "agy", range: "7d", window: "5h" },
      "multi-account",
    );
    return (
      <div className="max-w-5xl space-y-4">
        {short.series.map((series) => (
          <div key={`${series.account}-${series.bucket_id}-${series.slot}`} className="space-y-1">
            <h3 className="text-sm font-semibold text-starlight-parchment">
              {series.account} · {series.bucket_id} · 5h
            </h3>
            <RemainingChart
              series={series}
              resets={short.resets}
              timezone="UTC"
              label={`${series.account} · ${series.bucket_id} · 5h`}
            />
          </div>
        ))}
      </div>
    );
  },
};

export function WeeklyValueCharts() {
  const series = weeklyQuotaFixture(12, "default").series;
  const sufficient = series.find((item) => item.cycles.some((cycle) => cycle.status === "ok"));
  const partial = series.find((item) => item.cycles.some((cycle) => cycle.status === "partial"));
  if (!sufficient || !partial) {
    throw new Error("Missing weekly quota fixtures");
  }
  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h3 className="mb-1 text-sm font-semibold text-starlight-parchment">
          {sufficient.account} · {sufficient.bucket_id} · sufficient
        </h3>
        <WeeklyValueChart
          intervals={sufficient.cycles}
          timezone="UTC"
          label={`${sufficient.account} · ${sufficient.bucket_id} · sufficient`}
        />
      </div>
      <div>
        <h3 className="mb-1 text-sm font-semibold text-starlight-parchment">
          {partial.account} · {partial.bucket_id} · partial pricing
        </h3>
        <WeeklyValueChart
          intervals={partial.cycles}
          timezone="UTC"
          label={`${partial.account} · ${partial.bucket_id} · partial`}
        />
      </div>
    </div>
  );
}

export const WeeklyValue: Story = {
  render: () => <WeeklyValueCharts />,
};
