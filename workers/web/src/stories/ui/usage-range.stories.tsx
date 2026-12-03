import type { Meta, StoryObj } from "@storybook/react-vite";

import { RollingUsageSection } from "@bilan/ui";

import { usagePresentation } from "../../client-plugins";
import { buildAgyMixedRange, buildPopulatedRange, buildSparseRange } from "../fixtures";

const meta = {
  title: "UI/Usage/RollingUsageSection",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const HourlyAndDaily: Story = {
  render: () => (
    <div className="max-w-6xl space-y-5">
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">24h hourly</h3>
        <RollingUsageSection
          range={buildPopulatedRange("Asia/Shanghai", "24h")}
          mode="compact"
          presentations={usagePresentation}
        />
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">7d daily</h3>
        <RollingUsageSection
          range={buildPopulatedRange("Asia/Shanghai", "7d")}
          mode="compact"
          presentations={usagePresentation}
        />
      </div>
    </div>
  ),
};

export const SparseAndStepOnly: Story = {
  render: () => (
    <div className="max-w-6xl space-y-5">
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">
          Sparse coverage + unpriced model
        </h3>
        <RollingUsageSection
          range={buildSparseRange("UTC", "24h")}
          mode="compact"
          presentations={usagePresentation}
        />
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">
          AGY step-only series
        </h3>
        <RollingUsageSection
          range={buildAgyMixedRange("Asia/Shanghai", "24h")}
          mode="compact"
          presentations={usagePresentation}
        />
      </div>
    </div>
  ),
};
