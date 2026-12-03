import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import type { UsageRangeWindow } from "@bilan/shared";
import { UsageSection } from "@bilan/ui";

import { usagePresentation } from "../../client-plugins";
import { buildPopulatedRange } from "../fixtures";

const meta = {
  title: "UI/Usage/UsageSection",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function InteractiveRollingStory() {
  const [window, setWindow] = useState<UsageRangeWindow>("24h");
  const [timezone, setTimezone] = useState("Asia/Shanghai");
  const range = buildPopulatedRange(timezone, window);
  return (
    <div className="max-w-6xl">
      <UsageSection
        range={range}
        rangeWindow={window}
        timezone={timezone}
        onTimezoneChange={setTimezone}
        onWindowChange={setWindow}
        presentations={usagePresentation}
      />
    </div>
  );
}

export const InteractiveRolling: Story = {
  render: () => <InteractiveRollingStory />,
};

const approximate = buildPopulatedRange("Asia/Kolkata", "24h");

export const ApproximateAttribution: Story = {
  render: () => (
    <div className="max-w-6xl space-y-5">
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">
          Approximate attribution
        </h3>
        <UsageSection
          range={approximate}
          rangeWindow="24h"
          timezone="Asia/Kolkata"
          onTimezoneChange={() => undefined}
          onWindowChange={() => undefined}
          presentations={usagePresentation}
        />
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">Loading</h3>
        <UsageSection
          range={null}
          rangeWindow="24h"
          timezone="UTC"
          rangeLoading
          onTimezoneChange={() => undefined}
          onWindowChange={() => undefined}
          presentations={usagePresentation}
        />
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">Error</h3>
        <UsageSection
          range={null}
          rangeWindow="7d"
          timezone="UTC"
          rangeError="Rolling usage could not be loaded."
          onTimezoneChange={() => undefined}
          onWindowChange={() => undefined}
          presentations={usagePresentation}
        />
      </div>
    </div>
  ),
};
