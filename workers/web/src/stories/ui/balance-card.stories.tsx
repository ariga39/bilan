import type { Meta, StoryObj } from "@storybook/react-vite";

import type { BalanceView } from "@bilan/shared";
import { BalanceCard, BalancesEmptyState } from "@bilan/ui";

import { balancePresentation } from "../../client-plugins";
import { buildPopulatedOverview, FIXTURE_MONTH } from "../fixtures";

const meta = {
  title: "UI/Balance/BalanceCard",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const overview = buildPopulatedOverview("UTC", FIXTURE_MONTH);
const openrouter = overview.balances.find((balance) => balance.provider === "openrouter");
const deepseek = overview.balances.find((balance) => balance.provider === "deepseek");
if (!openrouter || !deepseek) {
  throw new Error("Missing balance fixtures");
}

const staleUnavailable: BalanceView = {
  ...deepseek,
  is_stale: true,
  is_available: false,
  data_age_seconds: 7200,
};
const missingBaseline: BalanceView = {
  ...openrouter,
  deltas: openrouter.deltas.map((delta) => ({
    ...delta,
    net_delta: null,
    reported_usage_delta: null,
    baseline_sampled_at: null,
    actual_interval_seconds: null,
    coverage: "unavailable" as const,
    coverage_reason: "missing_baseline" as const,
    history_complete: false,
  })),
};

function BalanceStory({ balance }: { balance: BalanceView }) {
  const presentation = balancePresentation(balance.provider);
  return (
    <BalanceCard
      balance={balance}
      label={presentation?.label ?? balance.provider}
      accent={presentation?.accent}
      reportsCumulativeUsage={presentation?.reportsCumulativeUsage ?? false}
    />
  );
}

export const ProviderStates: Story = {
  render: () => (
    <div className="grid max-w-5xl gap-4 lg:grid-cols-2">
      <BalanceStory balance={openrouter} />
      <BalanceStory balance={deepseek} />
      <BalanceStory balance={staleUnavailable} />
      <BalanceStory balance={missingBaseline} />
    </div>
  ),
};

export const EmptyState: Story = {
  render: () => (
    <div className="max-w-md">
      <BalancesEmptyState />
    </div>
  ),
};
