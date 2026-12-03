import type { Meta, StoryObj } from "@storybook/react-vite";

import { RollingBreakdown, groupBreakdownRows } from "@bilan/ui";

import { usagePresentation } from "../../client-plugins";
import { buildAgyMixedRange, buildPopulatedRange } from "../fixtures";

const meta = {
  title: "UI/Usage/RollingBreakdown",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const populated = buildPopulatedRange("UTC", "7d");
const mixed = buildAgyMixedRange("Asia/Shanghai", "24h");
const excludedRows = populated.rows.map((row, index) =>
  index === 0
    ? {
        ...row,
        model: "codex-auto-review",
        valuation: {
          usd: 0,
          priced: 0,
          excluded: row.unit_count,
          missing: [],
        },
      }
    : row,
);

export const PopulatedAndPartial: Story = {
  render: () => (
    <div className="max-w-6xl space-y-5">
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">
          Populated · partial coverage
        </h3>
        <RollingBreakdown
          groups={groupBreakdownRows(populated.rows, usagePresentation)}
          window="7d"
          mode="compact"
          presentations={usagePresentation}
        />
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">
          Excluded model · value shown as $0 outside coverage
        </h3>
        <RollingBreakdown
          groups={groupBreakdownRows(excludedRows, usagePresentation)}
          window="7d"
          mode="compact"
          presentations={usagePresentation}
        />
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">
          AGY step-only + missing rate
        </h3>
        <RollingBreakdown
          groups={groupBreakdownRows(mixed.rows, usagePresentation)}
          window="24h"
          mode="compact"
          presentations={usagePresentation}
        />
      </div>
    </div>
  ),
};
