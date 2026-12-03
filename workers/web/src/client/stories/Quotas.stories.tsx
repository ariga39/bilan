import type { Meta, StoryObj } from "@storybook/react-vite";

import { StoryRouter } from "./story-router";
import type { StoryArgs } from "./story-router";

const meta = {
  title: "Dashboard/Quotas",
  args: { scenario: "populated", quotaView: "google" },
  parameters: { layout: "fullscreen" },
  render: (args: StoryArgs) => <StoryRouter {...args} view="quotas" />,
} satisfies Meta<StoryArgs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Google: Story = {
  args: { scenario: "multi-account", quotaStory: "multi-account" },
};
export const ChatGPT: Story = { args: { quotaView: "chatgpt", quotaStory: "insufficient" } };
export const OpenCodeGo: Story = { name: "OpenCode Go", args: { quotaView: "opencode" } };
export const Resets: Story = { args: { quotaView: "resets", quotaStory: "mid-cycle" } };
export const Mobile: Story = {
  args: { quotaStory: "mid-cycle" },
  globals: { viewport: { value: "mobile" } },
};
export const Empty: Story = { args: { scenario: "empty" } };
