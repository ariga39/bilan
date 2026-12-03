import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { SelectPill, SelectPillGroup, SelectPills } from "@bilan/ui";

const meta = {
  title: "UI/Primitives/SelectPills",
  parameters: { layout: "padded" },
  excludeStories: ["InteractiveSelectPills"],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export function InteractiveSelectPills() {
  const [window, setWindow] = useState<"24h" | "7d" | "30d">("24h");
  const [format, setFormat] = useState<"compact" | "exact">("compact");
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <SelectPills
        label="Rolling usage window"
        values={["24h", "7d", "30d"] as const}
        current={window}
        onChange={setWindow}
      />
      <SelectPills
        label="Number format"
        values={[
          { value: "compact", label: "Compact" },
          { value: "exact", label: "Exact" },
        ]}
        current={format}
        onChange={setFormat}
      />
      <SelectPillGroup label="Custom pills">
        <SelectPill selected onClick={() => undefined}>
          Selected
        </SelectPill>
        <SelectPill selected={false} onClick={() => undefined}>
          Idle
        </SelectPill>
      </SelectPillGroup>
      <p className="text-xs text-muted-foreground">
        {window} · {format}
      </p>
    </div>
  );
}

export const Interactive: Story = {
  render: () => <InteractiveSelectPills />,
};
