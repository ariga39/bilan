import type { Meta, StoryObj } from "@storybook/react-vite";

import type { BalanceHistorySeries, BalanceView } from "@bilan/shared";
import { BalanceCard, BalanceHistoryChart } from "@bilan/ui";
import { openrouterClientDescriptor } from "@bilan/openrouter/ui";

import { buildPopulatedHistory, buildPopulatedOverview, FIXTURE_MONTH } from "../fixtures";

const meta = {
  title: "Providers/OpenRouter",
  parameters: { layout: "padded" },
  excludeStories: ["OpenRouterStates"],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const overview = buildPopulatedOverview("UTC", FIXTURE_MONTH);
const openrouterCandidate = overview.balances.find((balance) => balance.provider === "openrouter");
const seriesCandidate = buildPopulatedHistory("openrouter").series[0];
if (!openrouterCandidate || !seriesCandidate) {
  throw new Error("Missing OpenRouter fixtures");
}
const openrouter: BalanceView = openrouterCandidate;
const series: BalanceHistorySeries = seriesCandidate;

const discontinuity: BalanceView = {
  ...openrouter,
  deltas: openrouter.deltas.map((delta) =>
    delta.window_days === 7
      ? {
          ...delta,
          reported_usage_delta: 20,
          reported_usage_delta_discontinuity: true,
        }
      : delta,
  ),
};
const stale: BalanceView = {
  ...openrouter,
  is_stale: true,
  data_age_seconds: 7200,
};

function Card({ balance }: { balance: BalanceView }) {
  return (
    <BalanceCard
      balance={balance}
      label={openrouterClientDescriptor.plugin.label}
      accent={openrouterClientDescriptor.accent}
      reportsCumulativeUsage={openrouterClientDescriptor.plugin.reportsCumulativeUsage}
    />
  );
}

export function OpenRouterStates() {
  return (
    <div className="grid max-w-5xl gap-4 lg:grid-cols-2">
      <Card balance={openrouter} />
      <Card balance={discontinuity} />
      <Card balance={stale} />
      <div className="min-w-0">
        <BalanceHistoryChart
          series={series}
          label={openrouterClientDescriptor.plugin.label}
          lineColor={openrouterClientDescriptor.accent.line}
        />
      </div>
    </div>
  );
}

export const CardAndHistory: Story = {
  render: () => <OpenRouterStates />,
};

export const Mobile: Story = {
  render: () => (
    <div className="max-w-md space-y-3">
      <Card balance={openrouter} />
      <BalanceHistoryChart
        series={series}
        label={openrouterClientDescriptor.plugin.label}
        lineColor={openrouterClientDescriptor.accent.line}
      />
    </div>
  ),
  globals: { viewport: { value: "mobile" } },
};
