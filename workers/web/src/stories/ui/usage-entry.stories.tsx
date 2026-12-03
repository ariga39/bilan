import type { Meta, StoryObj } from "@storybook/react-vite";

import { UsageEntry } from "@bilan/ui";

import { usagePresentation } from "../../client-plugins";
import { buildEmptyOverview, buildPopulatedOverview, FIXTURE_MONTH } from "../fixtures";

const meta = {
  title: "UI/Usage/UsageEntry",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const populated = buildPopulatedOverview("UTC", FIXTURE_MONTH);
const empty = buildEmptyOverview("UTC", FIXTURE_MONTH);

export const States: Story = {
  render: () => (
    <div className="max-w-5xl space-y-5">
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">
          Populated month · valuation and source entries
        </h3>
        <UsageEntry
          overview={populated}
          href="/usage/24h"
          onOpenUsage={() => undefined}
          presentations={usagePresentation}
        />
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">Empty month</h3>
        <UsageEntry
          overview={empty}
          href="/usage/24h"
          onOpenUsage={() => undefined}
          presentations={usagePresentation}
        />
      </div>
    </div>
  ),
};
