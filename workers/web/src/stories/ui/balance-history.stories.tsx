import type { Meta, StoryObj } from "@storybook/react-vite";

import type { BalanceHistorySeries } from "@bilan/shared";
import { BalanceHistoryChart } from "@bilan/ui";

import { balancePresentation } from "../../client-plugins";
import { buildPopulatedHistory } from "../fixtures";

const meta = {
  title: "UI/Balance/BalanceHistoryChart",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const openrouterSeries = buildPopulatedHistory("openrouter").series[0];
const deepseekSeries = buildPopulatedHistory("deepseek").series[0];
if (!openrouterSeries || !deepseekSeries) {
  throw new Error("Missing balance history fixtures");
}

const emptySeries: BalanceHistorySeries = {
  account: "primary",
  currency: "USD",
  points: [],
};

function Chart({
  series,
  provider,
  label,
}: {
  series: BalanceHistorySeries;
  provider: string;
  label: string;
}) {
  const descriptor = balancePresentation(provider);
  return (
    <div className="min-w-0">
      <BalanceHistoryChart
        series={series}
        label={label}
        lineColor={descriptor?.accent.line ?? "var(--chart-1)"}
      />
    </div>
  );
}

export const SingleCurrency: Story = {
  render: () => (
    <div className="max-w-3xl">
      <Chart series={openrouterSeries} provider="openrouter" label="OpenRouter" />
    </div>
  ),
};

export const MultiCurrencySideBySide: Story = {
  render: () => (
    <div className="grid max-w-5xl gap-4 lg:grid-cols-2">
      <Chart series={deepseekSeries} provider="deepseek" label="DeepSeek" />
      <Chart series={openrouterSeries} provider="openrouter" label="OpenRouter" />
    </div>
  ),
};

export const EmptySeries: Story = {
  render: () => (
    <div className="max-w-3xl">
      <BalanceHistoryChart series={emptySeries} label="OpenRouter" />
    </div>
  ),
};
