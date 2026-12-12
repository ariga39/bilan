import type { Meta, StoryObj } from "@storybook/react-vite";

import { STORYBOOK_SCENARIOS } from "./scenarios";
import type { StoryArgs } from "./story-router";
import { StoryRouter } from "./story-router";

const meta = {
  title: "Dashboard/Overview",
  parameters: {
    layout: "fullscreen",
  },
  argTypes: {
    scenario: {
      control: "select",
      options: STORYBOOK_SCENARIOS,
    },
  },
  render: (args: StoryArgs) => (
    <StoryRouter key={`overview-${args.scenario}-${args.timezone}`} {...args} view="overview" />
  ),
} satisfies Meta<StoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
  name: "Default",
  args: { scenario: "populated" },
};

export const Mobile: Story = {
  name: "Mobile",
  args: { scenario: "populated" },
  globals: { viewport: { value: "mobile" } },
};

export const MultiAccountAgy: Story = {
  name: "Multi-account & AGY",
  args: { scenario: "multi-account" },
};

export const Stale: Story = {
  name: "Stale",
  args: { scenario: "stale" },
};

export const FailedAttempt: Story = {
  name: "Failed attempt",
  args: { scenario: "failed" },
};

export const ClockAnomaly: Story = {
  name: "Clock anomaly",
  args: { scenario: "anomalous" },
};

export const MissingReset: Story = {
  name: "Missing reset",
  args: { scenario: "missing-reset" },
};

export const FundedProvider: Story = {
  name: "Funded provider",
  args: { scenario: "funded-provider" },
};

export const Empty: Story = {
  name: "Empty",
  args: { scenario: "empty" },
};

export const Loading: Story = {
  name: "Loading",
  args: { scenario: "loading" },
};

export const ErrorState: Story = {
  name: "Error",
  args: { scenario: "failure" },
};
export const UnconfiguredMobile: Story = {
  args: Empty.args,
  globals: { viewport: { value: "mobile" } },
};
export const StaleMobile: Story = { args: Stale.args, globals: { viewport: { value: "mobile" } } };
