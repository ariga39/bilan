import type { Meta, StoryObj } from "@storybook/react-vite";
import { Sparkles } from "lucide-react";
import type { ReactNode } from "react";

import { dashboardQuotaSubjects } from "@bilan/shared";
import type { QuotaSubject } from "@bilan/shared";
import {
  AnomalyWarning,
  AttemptWarning,
  QuotaCardShell,
  SoulGemRing,
  SubjectMetaRow,
} from "@bilan/ui";

import { subscriptionPlugin } from "../../plugins";
import { buildPopulatedOverview, FIXED_NOW, FIXTURE_MONTH } from "../fixtures";

const meta = {
  title: "UI/Quota/QuotaCardShell",
  parameters: { layout: "padded" },
  excludeStories: ["QuotaCardShellStates"],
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

function Shell({
  title,
  subjects,
  children,
}: {
  title: string;
  subjects: Array<QuotaSubject>;
  children: ReactNode;
}) {
  return (
    <QuotaCardShell
      title={title}
      titleClassName="text-starlight-codex"
      titleIcon={<Sparkles className="size-4 text-starlight-codex-soft" />}
      subjects={subjects}
      mascotSrc="/mascot-chatgpt.png"
      mascotGlowFilter="drop-shadow(0 0 14px rgba(226, 232, 240, 0.5))"
    >
      {children}
    </QuotaCardShell>
  );
}

const single = pick("codex");
const second = { ...single, account: "ChatGPT#2" };
const multi = [single, second];
const stale = {
  ...single,
  latest_valid: single.latest_valid
    ? { ...single.latest_valid, is_stale: true, sample_age_seconds: 7200 }
    : null,
};
const failedAttempt = {
  ...stale,
  latest_attempt: {
    sample_id: "fixture-error",
    observer_machine: "gateway-a",
    sampled_at: "2026-11-27T11:58:00Z",
    sample_age_seconds: 120,
    status: "error" as const,
    time_anomaly: null,
    error_summary: "upstream_error",
  },
};
const warnedSecond = {
  ...stale,
  account: "ChatGPT#2",
  latest_attempt: {
    sample_id: "fixture-empty",
    observer_machine: "gateway-a",
    sampled_at: "2026-11-27T11:59:00Z",
    sample_age_seconds: 60,
    status: "empty" as const,
    time_anomaly: null,
    error_summary: null,
  },
  anomalies: [
    {
      sample_id: "fixture-anomaly",
      observer_machine: "gateway-a",
      sampled_at: "2099-01-01T00:00:00Z",
      sample_age_seconds: null,
      status: "error" as const,
      time_anomaly: "future_clock_skew",
      error_summary: null,
    },
  ],
};

function SubjectContent({ subject, showAccount }: { subject: QuotaSubject; showAccount: boolean }) {
  return (
    <div className="space-y-2 border-t border-starlight-gold/15 pt-3 first:border-t-0 first:pt-0">
      <SubjectMetaRow subject={subject} showAccount={showAccount} />
      <AttemptWarning attempt={subject.latest_attempt} />
      <AnomalyWarning subject={subject} />
      {subject.latest_valid?.windows.map((window) => (
        <SoulGemRing key={`${window.bucket_id}-${window.slot}`} window={window} />
      ))}
    </div>
  );
}

export function QuotaCardShellStates() {
  return (
    <div className="grid max-w-5xl gap-4 lg:grid-cols-2">
      <Shell title="Single account" subjects={[single]}>
        <SubjectContent subject={single} showAccount={false} />
      </Shell>
      <Shell title="Multiple accounts" subjects={multi}>
        {multi.map((subject) => (
          <SubjectContent key={subject.account} subject={subject} showAccount />
        ))}
      </Shell>
      <Shell
        title="Stale + failed / empty attempts + clock anomaly"
        subjects={[failedAttempt, warnedSecond]}
      >
        {[failedAttempt, warnedSecond].map((subject) => (
          <SubjectContent key={subject.account} subject={subject} showAccount />
        ))}
      </Shell>
      <Shell title="No observations" subjects={[]}>
        <p className="rounded-xl border border-dashed border-starlight-gold/25 px-3 py-4 text-center text-xs text-muted-foreground">
          No quota observations yet.
        </p>
      </Shell>
    </div>
  );
}

export const States: Story = {
  render: () => <QuotaCardShellStates />,
};
