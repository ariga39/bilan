import type { Meta, StoryObj } from "@storybook/react-vite";

import { Badge } from "@bilan/ui";

const meta = {
  title: "UI/Primitives/Badge",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Variants: Story = {
  render: () => (
    <div className="flex max-w-2xl flex-wrap items-center gap-3">
      <Badge>Default</Badge>
      <Badge variant="secondary">Secondary</Badge>
      <Badge variant="outline">Outline</Badge>
      <Badge variant="destructive">Destructive</Badge>
      <Badge
        variant="outline"
        className="rounded-full border-amber-400/40 bg-amber-500/15 px-2 py-0 text-[10px] text-amber-200"
      >
        Stale
      </Badge>
      <Badge
        variant="outline"
        className="rounded-full border-pink-400/65 bg-pink-500/25 px-2 py-0 text-[10px] text-pink-200"
      >
        Tightest
      </Badge>
      <Badge variant="outline" className="rounded-full border-starlight-gold/30">
        Partial · 66.7%
      </Badge>
    </div>
  ),
};
