import type { Meta, StoryObj } from "@storybook/react-vite";

import { dashboardQuotaSubjects } from "@bilan/shared";
import type { QuotaSubject } from "@bilan/shared";
import { OpenCodeOverview } from "@bilan/opencode/ui";

import { subscriptionPlugin } from "../../plugins";
import { buildPopulatedOverview, FIXED_NOW, FIXTURE_MONTH } from "../fixtures";

const meta = {
  title: "Providers/OpenCode",
  parameters: { layout: "padded" },
  excludeStories: ["OpenCodeStates"],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const overview = buildPopulatedOverview("UTC", FIXTURE_MONTH);
const projected = dashboardQuotaSubjects(
  overview.quotas.subjects,
  new Date(FIXED_NOW),
  subscriptionPlugin,
);
const subjects = projected.filter((subject) => subject.source === "opencode");
const firstCandidate = subjects[0];
if (!firstCandidate) {
  throw new Error("Missing OpenCode quota fixtures");
}
const first: QuotaSubject = firstCandidate;
const staleFailure =
  subjects.find((subject) => subject.latest_attempt?.status === "error") ?? first;

function withRemaining(subject: QuotaSubject, account: string, remaining: number): QuotaSubject {
  return {
    ...subject,
    account,
    latest_valid: subject.latest_valid
      ? {
          ...subject.latest_valid,
          windows: subject.latest_valid.windows.map((window) => ({
            ...window,
            remaining_percent: remaining,
            used_percent: 100 - remaining,
            status: "ok",
          })),
        }
      : null,
  };
}

const healthyMulti = [withRemaining(first, "Go#1", 35), withRemaining(first, "Go#2", 80)];

export function OpenCodeStates() {
  return (
    <div className="grid max-w-5xl gap-4 lg:grid-cols-2">
      <OpenCodeOverview subjects={healthyMulti} />
      <OpenCodeOverview subjects={[first]} />
      <OpenCodeOverview subjects={[staleFailure]} />
      <OpenCodeOverview subjects={[]} />
    </div>
  );
}

export const States: Story = {
  render: () => <OpenCodeStates />,
};

export const Mobile: Story = {
  render: () => (
    <div className="max-w-md">
      <OpenCodeOverview subjects={healthyMulti} />
    </div>
  ),
  globals: { viewport: { value: "mobile" } },
};
