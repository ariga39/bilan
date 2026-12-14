import type { Meta, StoryObj } from "@storybook/react-vite";
import { StoryRouter } from "./story-router";
const meta = {
  title: "Dashboard/Activity",
  component: StoryRouter,
  parameters: { layout: "fullscreen" },
  args: { view: "activity", scenario: "populated" },
} satisfies Meta<typeof StoryRouter>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Desktop: Story = {};
export const Mobile: Story = { globals: { viewport: { value: "mobile" } } };
export const RepoValuation: Story = { args: { scenario: "repo-valuation" } };
export const RepoValuationMobile: Story = { ...RepoValuation, ...Mobile };
export const MaskedRepo: Story = { args: { scenario: "masked-repo" } };
export const MaskedRepoMobile: Story = { ...MaskedRepo, ...Mobile };
export const Empty: Story = { args: { scenario: "empty" } };
export const Stale: Story = { args: { scenario: "stale" } };
export const ClearMobile: Story = { ...Mobile, ...Empty };
export const StaleMobile: Story = { ...Mobile, ...Stale };
