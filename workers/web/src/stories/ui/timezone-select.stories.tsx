import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { TimezoneSelect } from "@bilan/ui";

const meta = {
  title: "UI/Common/TimezoneSelect",
  parameters: { layout: "padded" },
  excludeStories: ["InteractiveTimezone"],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export function InteractiveTimezone() {
  const [timezone, setTimezone] = useState("Asia/Shanghai");
  return (
    <div className="flex max-w-md flex-col gap-3">
      <TimezoneSelect id="storybook-timezone" timezone={timezone} onChange={setTimezone} />
      <p className="text-xs text-muted-foreground">Selected timezone: {timezone}</p>
    </div>
  );
}

export const Interactive: Story = {
  render: () => <InteractiveTimezone />,
};
