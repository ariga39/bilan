import type { QuotaSubject } from "@bilan/shared";
import {
  AttemptWarning,
  AnomalyWarning,
  Badge,
  DiamondManaRow,
  QuotaCardShell,
  cn,
  formatAge,
  formatDateTime,
  subjectLowestRemaining,
} from "@bilan/ui";
import type { SubscriptionClientDescriptor } from "@bilan/ui";
import { Sparkles } from "lucide-react";

import { opencodePlugin } from "./index";

function OpenCodeKeyCard({ subject, isTightest }: { subject: QuotaSubject; isTightest: boolean }) {
  const valid = subject.latest_valid;
  const windows = valid?.windows ?? [];
  return (
    <div
      className={cn(
        "min-w-0 space-y-2 rounded-xl border border-starlight-gold/22 bg-starlight-veil/85 px-3.5 py-2.5",
        isTightest &&
          "border-pink-400/60 bg-gradient-to-r from-pink-500/18 via-starlight-gradient-mid/92 to-violet-500/18 shadow-[0_0_24px_-8px_rgba(244,114,182,0.55)]",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-xs font-medium text-starlight-mist">
            {subject.account}
          </span>
          {isTightest ? (
            <Badge
              variant="outline"
              className="rounded-full border-pink-400/65 bg-pink-500/25 px-2 py-0 text-[10px] text-pink-200"
            >
              <Sparkles className="size-2.5" />
              Tightest
            </Badge>
          ) : null}
          {valid?.is_stale ? (
            <Badge
              variant="outline"
              className="rounded-full border-amber-400/40 bg-amber-500/15 px-2 py-0 text-[10px] text-amber-200"
            >
              Stale
            </Badge>
          ) : null}
        </div>
        {valid ? (
          <span
            className="text-[11px] text-muted-foreground"
            title={formatDateTime(valid.sampled_at)}
          >
            {formatAge(valid.sample_age_seconds)}
          </span>
        ) : null}
      </div>
      <AttemptWarning attempt={subject.latest_attempt} />
      <AnomalyWarning subject={subject} />
      {windows.length > 0 ? (
        <div className="grid gap-2.5 sm:grid-cols-3">
          {windows.map((window) => (
            <DiamondManaRow key={`${window.bucket_id}-${window.slot}`} window={window} />
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No valid quota windows.</p>
      )}
    </div>
  );
}

export function OpenCodeOverview({ subjects }: { subjects: Array<QuotaSubject> }) {
  let tightestAccount: string | null = null;
  let tightestValue = Number.POSITIVE_INFINITY;
  for (const subject of subjects) {
    const score = subjectLowestRemaining(subject);
    if (score < tightestValue) {
      tightestValue = score;
      tightestAccount = subject.account;
    }
  }
  const hasMultiple = subjects.length > 1;
  const label = opencodePlugin.quotaLabel;
  return (
    <QuotaCardShell
      title={label}
      titleClassName="text-starlight-opencode"
      titleIcon={<Sparkles className="size-4 text-[#38bdf8]" />}
      subjects={subjects}
      mascotSrc="/mascot-deepseek.png"
      mascotGlowFilter="drop-shadow(0 0 14px rgba(56, 189, 248, 0.5))"
      cardClassName="mt-14 sm:mt-16"
      contentClassName="space-y-2.5"
      headerMeta={
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          DeepSeek · {subjects.length} active {subjects.length === 1 ? "key" : "keys"} · 7d
        </p>
      }
    >
      {subjects.length === 0 ? (
        <p className="rounded-xl border border-dashed border-starlight-gold/25 px-3 py-3 text-xs text-muted-foreground">
          No active OpenCode Go keys in the last 7 days.
        </p>
      ) : (
        subjects.map((subject) => (
          <OpenCodeKeyCard
            key={`${subject.source}-${subject.account}`}
            subject={subject}
            isTightest={hasMultiple && subject.account === tightestAccount && tightestValue <= 35}
          />
        ))
      )}
    </QuotaCardShell>
  );
}

export const opencodeClientDescriptor = {
  plugin: opencodePlugin,
  overviewQuota: {
    slot: "quota-wide",
    order: 0,
    Component: OpenCodeOverview,
  },
  usage: {
    order: 2,
    accent: {
      dot: "bg-starlight-amber shadow-[0_0_8px_rgba(252,211,77,0.75)]",
      title: "text-starlight-opencode",
      accentLine: "from-starlight-amber/60 via-starlight-opencode/45 to-transparent",
    },
  },
  quotas: {
    order: 2,
    tabLabel: "OpenCode Go",
  },
} satisfies SubscriptionClientDescriptor;
