import type { Meta, StoryObj } from "@storybook/react-vite";

import { STORYBOOK_SCENARIOS } from "./scenarios";
import type { StoryArgs } from "./story-router";
import { StoryRouter } from "./story-router";

const meta = {
  title: "Dashboard/Usage",
  parameters: {
    layout: "fullscreen",
  },
  argTypes: {
    scenario: {
      control: "select",
      options: STORYBOOK_SCENARIOS,
    },
    range: {
      control: "select",
      options: ["24h", "7d", "30d"],
    },
  },
  render: (args: StoryArgs) => (
    <StoryRouter
      key={`usage-${args.scenario}-${args.timezone}-${args.range}`}
      {...args}
      view="usage"
    />
  ),
} satisfies Meta<StoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Rolling24h: Story = {
  name: "Rolling 24h",
  args: { scenario: "populated", range: "24h" },
};

export const Rolling7d: Story = {
  name: "Rolling 7d",
  args: { scenario: "populated", range: "7d" },
};

export const Rolling30d: Story = {
  name: "Rolling 30d",
  args: { scenario: "populated", range: "30d" },
};

export const Mobile: Story = {
  name: "Mobile",
  args: { scenario: "populated", range: "24h" },
  globals: { viewport: { value: "mobile" } },
};

export const AgyAndUnpriced: Story = {
  name: "AGY & unpriced",
  args: { scenario: "usage-agy-mixed", range: "24h" },
};

export const SparseCoverage: Story = {
  name: "Sparse coverage",
  args: { scenario: "usage-sparse", range: "24h" },
};

export const ApproximateTimezone: Story = {
  name: "Approximate timezone",
  args: { scenario: "populated", timezone: "Asia/Kolkata", range: "7d" },
};

export const Empty: Story = {
  name: "Empty",
  args: { scenario: "empty", range: "24h" },
};
