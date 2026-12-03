import type { Meta, StoryObj } from "@storybook/react-vite";

import type { BalanceHistorySeries, BalanceView } from "@bilan/shared";
import { BalanceCard, BalanceHistoryChart } from "@bilan/ui";
import { deepseekClientDescriptor } from "@bilan/deepseek/ui";

import { buildPopulatedHistory, buildPopulatedOverview, FIXTURE_MONTH } from "../fixtures";

const meta = {
  title: "Providers/DeepSeek",
  parameters: { layout: "padded" },
  excludeStories: ["DeepSeekStates"],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const overview = buildPopulatedOverview("UTC", FIXTURE_MONTH);
const cnyCandidate = overview.balances.find((balance) => balance.provider === "deepseek");
const cnySeriesCandidate = buildPopulatedHistory("deepseek").series[0];
if (!cnyCandidate || !cnySeriesCandidate) {
  throw new Error("Missing DeepSeek fixtures");
}
const cny: BalanceView = cnyCandidate;
const cnySeries: BalanceHistorySeries = cnySeriesCandidate;

const missingBaseline = cny.deltas.map((delta) => ({
  ...delta,
  net_delta: null,
  reported_usage_delta: null,
  baseline_sampled_at: null,
  actual_interval_seconds: null,
  coverage: "unavailable" as const,
  coverage_reason: "missing_baseline" as const,
  history_complete: false,
}));
const usd: BalanceView = {
  ...cny,
  currency: "USD",
  total_balance: 11.25,
  topped_up_balance: 10,
  granted_balance: 1.25,
  cumulative_usage: null,
  credit_limit: null,
  is_available: true,
  is_stale: false,
  data_age_seconds: 120,
  deltas: missingBaseline,
};
const unavailable: BalanceView = {
  ...cny,
  is_available: false,
  is_stale: true,
  data_age_seconds: 7200,
  deltas: missingBaseline,
};
const lastHistoryIndex = cnySeries.points.length - 1;
const usdSeries: BalanceHistorySeries = {
  account: "primary",
  currency: "USD",
  points: cnySeries.points.map((point, index) => ({
    ...point,
    total_balance: point.total_balance === null ? null : 11.25 + (lastHistoryIndex - index) * 0.12,
    cumulative_usage: null,
  })),
};

function Card({ balance }: { balance: BalanceView }) {
  return (
    <BalanceCard
      balance={balance}
      label={deepseekClientDescriptor.plugin.label}
      accent={deepseekClientDescriptor.accent}
      reportsCumulativeUsage={deepseekClientDescriptor.plugin.reportsCumulativeUsage}
    />
  );
}

function History({ series, label }: { series: BalanceHistorySeries; label: string }) {
  return (
    <BalanceHistoryChart
      series={series}
      label={label}
      lineColor={deepseekClientDescriptor.accent.line}
    />
  );
}

export function DeepSeekStates() {
  return (
    <div className="grid max-w-5xl gap-4 lg:grid-cols-2">
      <Card balance={cny} />
      <Card balance={usd} />
      <Card balance={unavailable} />
      <div className="min-w-0">
        <History series={cnySeries} label="DeepSeek · CNY" />
      </div>
      <div className="min-w-0">
        <History series={usdSeries} label="DeepSeek · USD" />
      </div>
    </div>
  );
}

export const CardAndHistory: Story = {
  render: () => <DeepSeekStates />,
};

export const Mobile: Story = {
  render: () => (
    <div className="max-w-md space-y-3">
      <Card balance={cny} />
      <Card balance={usd} />
      <History series={cnySeries} label="DeepSeek · CNY" />
      <History series={usdSeries} label="DeepSeek · USD" />
    </div>
  ),
  globals: { viewport: { value: "mobile" } },
};
