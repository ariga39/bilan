import type { Meta, StoryObj } from "@storybook/react-vite";

import { RollingBreakdown, groupBreakdownRows } from "@bilan/ui";

import { usagePresentation } from "../../client-plugins";
import { buildAgyMixedRange, buildPopulatedRange, buildSparseRange } from "../fixtures";

const meta = {
  title: "UI/Usage/RollingBreakdown",
  parameters: { layout: "padded" },
  excludeStories: ["RollingBreakdownStates"],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const populated = buildPopulatedRange("UTC", "7d");
const sparse = buildSparseRange("UTC", "7d");
const mixed = buildAgyMixedRange("Asia/Shanghai", "24h");
const excludedRow = populated.rows.find((row) => row.source === "codex");
if (!excludedRow) {
  throw new Error("Missing Codex usage fixture");
}
const excludedRows = [
  {
    ...excludedRow,
    model: "codex-auto-review",
    valuation: {
      usd: 0,
      priced: 0,
      excluded: excludedRow.unit_count,
      missing: [],
    },
  },
];

export function RollingBreakdownStates() {
  return (
    <div className="max-w-6xl space-y-5">
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">Populated</h3>
        <RollingBreakdown
          groups={groupBreakdownRows(populated.rows, usagePresentation)}
          window="7d"
          mode="compact"
          presentations={usagePresentation}
        />
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">
          Partial token coverage
        </h3>
        <RollingBreakdown
          groups={groupBreakdownRows(sparse.rows, usagePresentation)}
          window="7d"
          mode="compact"
          presentations={usagePresentation}
        />
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">
          Excluded Codex auto-review · $0 outside measured coverage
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
  );
}

export const PopulatedAndPartial: Story = {
  render: () => <RollingBreakdownStates />,
};
