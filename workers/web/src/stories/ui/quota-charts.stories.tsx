import type { Meta, StoryObj } from "@storybook/react-vite";

import { RemainingChart, WeeklyValueChart } from "@bilan/ui";

import { quotaHistoryFixture, weeklyQuotaFixture } from "../quota-fixtures";

const meta = {
  title: "UI/Quota/QuotaCharts",
  parameters: { layout: "padded" },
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

export const WeeklyValue: Story = {
  render: () => {
    const sufficient = weeklyQuotaFixture(12, "default").series[0];
    const insufficient = weeklyQuotaFixture(12, "insufficient").series[0];
    if (!sufficient || !insufficient) {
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
            {insufficient.account} · {insufficient.bucket_id} · insufficient sample
          </h3>
          <WeeklyValueChart
            intervals={insufficient.cycles}
            timezone="UTC"
            label={`${insufficient.account} · ${insufficient.bucket_id} · insufficient`}
          />
        </div>
      </div>
    );
  },
};
