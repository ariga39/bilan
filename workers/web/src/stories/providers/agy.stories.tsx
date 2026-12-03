import type { Meta, StoryObj } from "@storybook/react-vite";

import { dashboardQuotaSubjects } from "@bilan/shared";
import type { QuotaSubject, QuotaWindow } from "@bilan/shared";
import { GoogleAISubsCard } from "@bilan/agy/ui";

import { subscriptionPlugin } from "../../plugins";
import { buildPopulatedOverview, FIXED_NOW, FIXTURE_MONTH } from "../fixtures";

const meta = {
  title: "Providers/AGY",
  parameters: { layout: "padded" },
  excludeStories: ["AgyStates"],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const overview = buildPopulatedOverview("UTC", FIXTURE_MONTH);
const projected = dashboardQuotaSubjects(
  overview.quotas.subjects,
  new Date(FIXED_NOW),
  subscriptionPlugin,
);

function pick(source: string): QuotaSubject {
  const subject = projected.find((item) => item.source === source);
  if (!subject) {
    throw new Error(`Missing ${source} quota fixture`);
  }
  return subject;
}

function withWindows(subject: QuotaSubject, extra: Array<QuotaWindow>): QuotaSubject {
  return subject.latest_valid
    ? {
        ...subject,
        latest_valid: {
          ...subject.latest_valid,
          windows: [...subject.latest_valid.windows, ...extra],
        },
      }
    : subject;
}

function otherModels(status: QuotaWindow["status"]): QuotaWindow {
  return {
    bucket_id: "Claude and GPT models",
    slot: "3p-weekly",
    label: "7d",
    used_percent: status === "limited" ? 92 : 38,
    remaining_percent: status === "limited" ? 8 : 62,
    status,
    resets_at: "2026-12-03T00:00:00Z",
    reset_in_seconds: 432_000,
    window_duration_mins: 10_080,
  };
}

const base = { ...pick("agy"), anomalies: [] };
const primary = withWindows(base, [otherModels("ok")]);
const withAlert = withWindows(base, [otherModels("limited")]);
const second = { ...primary, account: "Google#2" };
const staleFailure: QuotaSubject = {
  ...withAlert,
  anomalies: [],
  latest_valid: withAlert.latest_valid
    ? { ...withAlert.latest_valid, is_stale: true, sample_age_seconds: 7200 }
    : null,
  latest_attempt: {
    sample_id: "agy-failure",
    observer_machine: "studio-a",
    sampled_at: "2026-11-27T11:56:00Z",
    sample_age_seconds: 240,
    status: "error",
    time_anomaly: null,
    error_summary: "upstream_error",
  },
};

export function AgyStates() {
  return (
    <div className="grid max-w-5xl gap-4 lg:grid-cols-2">
      <GoogleAISubsCard subjects={[primary]} />
      <GoogleAISubsCard subjects={[withAlert]} />
      <GoogleAISubsCard subjects={[primary, second]} />
      <GoogleAISubsCard subjects={[staleFailure]} />
      <GoogleAISubsCard subjects={[]} />
    </div>
  );
}

export const States: Story = {
  render: () => <AgyStates />,
};

export const Mobile: Story = {
  render: () => (
    <div className="max-w-md">
      <GoogleAISubsCard subjects={[withAlert]} />
    </div>
  ),
  globals: { viewport: { value: "mobile" } },
};
