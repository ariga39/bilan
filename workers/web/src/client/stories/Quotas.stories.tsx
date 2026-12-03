import type { Meta, StoryObj } from "@storybook/react-vite";

import { StoryRouter } from "./story-router";
import type { StoryArgs } from "./story-router";

const meta = {
  title: "Dashboard/Quotas",
  args: { scenario: "populated", quotaRange: "30d" },
  parameters: { layout: "fullscreen" },
  render: (args: StoryArgs) => (
    <StoryRouter key={args.quotaStory ?? "default"} {...args} view="quotas" />
  ),
} satisfies Meta<StoryArgs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const MidCycleReset: Story = { name: "Mid-cycle reset", args: { quotaStory: "mid-cycle" } };
export const InsufficientSample: Story = {
  name: "Insufficient sample",
  args: { quotaStory: "insufficient" },
};
export const MultiAccount: Story = {
  name: "Multi-account",
  args: { scenario: "multi-account", quotaStory: "multi-account" },
};
export const Mobile: Story = { globals: { viewport: { value: "mobile" } } };
export const Empty: Story = { args: { scenario: "empty", quotaStory: "empty" } };
