import type { Meta, StoryObj } from "@storybook/react-vite";

import { dashboardQuotaSubjects } from "@bilan/shared";
import type { QuotaSubject, QuotaWindow } from "@bilan/shared";
import { ChatGPTSubsCard } from "@bilan/codex/ui";

import { subscriptionPlugin } from "../../plugins";
import { buildPopulatedOverview, FIXED_NOW, FIXTURE_MONTH } from "../fixtures";

const meta = {
  title: "Providers/Codex",
  parameters: { layout: "padded" },
  excludeStories: ["CodexStates"],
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

function withWindows(subject: QuotaSubject, windows: Array<QuotaWindow>): QuotaSubject {
  return subject.latest_valid
    ? { ...subject, latest_valid: { ...subject.latest_valid, windows } }
    : subject;
}

const weekly: QuotaWindow = {
  bucket_id: "codex-weekly",
  slot: "weekly",
  label: "7d",
  used_percent: 35,
  remaining_percent: 65,
  status: "ok",
  resets_at: "2026-12-03T00:00:00Z",
  reset_in_seconds: 432_000,
  window_duration_mins: 10_080,
};

const base = pick("codex");
const baseWindows = (base.latest_valid?.windows ?? []).map((window) =>
  window.slot === "5h"
    ? { ...window, label: "5h", status: "ok" as const, used_percent: 36, remaining_percent: 64 }
    : window,
);
const single = withWindows(base, [...baseWindows, weekly]);
const second = withWindows({ ...single, account: "ChatGPT#2" }, [
  ...baseWindows,
  {
    ...weekly,
    bucket_id: "codex-weekly-2",
    used_percent: 72,
    remaining_percent: 28,
  },
]);
const staleFailure: QuotaSubject = {
  ...single,
  latest_valid: single.latest_valid
    ? { ...single.latest_valid, is_stale: true, sample_age_seconds: 7200 }
    : null,
  latest_attempt: {
    sample_id: "codex-failure",
    observer_machine: "machine-a",
    sampled_at: "2026-11-27T11:58:00Z",
    sample_age_seconds: 120,
    status: "error",
    time_anomaly: null,
    error_summary: "upstream_error",
  },
};
const anomalous: QuotaSubject = {
  ...single,
  anomalies: [
    {
      sample_id: "codex-anomaly",
      observer_machine: "machine-a",
      sampled_at: "2099-01-01T00:00:00Z",
      sample_age_seconds: null,
      status: "error",
      time_anomaly: "future_clock_skew",
      error_summary: null,
    },
  ],
};

export function CodexStates() {
  return (
    <div className="grid max-w-5xl gap-4 lg:grid-cols-2">
      <ChatGPTSubsCard subjects={[single]} />
      <ChatGPTSubsCard subjects={[single, second]} />
      <ChatGPTSubsCard subjects={[staleFailure]} />
      <ChatGPTSubsCard subjects={[anomalous]} />
      <ChatGPTSubsCard subjects={[]} />
    </div>
  );
}

export const States: Story = {
  render: () => <CodexStates />,
};

export const Mobile: Story = {
  render: () => (
    <div className="max-w-md">
      <ChatGPTSubsCard subjects={[single, second]} />
    </div>
  ),
  globals: { viewport: { value: "mobile" } },
};
