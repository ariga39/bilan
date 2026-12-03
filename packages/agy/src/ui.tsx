import { isFiveHourWindow, isWeeklyWindow } from "@bilan/shared";
import type { QuotaSubject, QuotaWindow } from "@bilan/shared";
import {
  AttemptWarning,
  AnomalyWarning,
  QuotaCardShell,
  SoulGemRing,
  SubjectMetaRow,
  cn,
  windowGroups,
} from "@bilan/ui";
import type { SubscriptionClientDescriptor } from "@bilan/ui";
import { Sparkles } from "lucide-react";

import { agyPlugin } from "./index";

function renderBucketWindows(
  subject: QuotaSubject,
  group: { bucketId: string; windows: Array<QuotaWindow> },
) {
  const weekly = group.windows.find(isWeeklyWindow);
  const fiveHour = group.windows.find(isFiveHourWindow);
  if (weekly && fiveHour) {
    const extraWindows = group.windows.filter((w) => w !== weekly && w !== fiveHour);
    return (
      <div key={`agy-${subject.account}-${group.bucketId}`} className="flex min-w-0 flex-col gap-2">
        <SoulGemRing
          window={weekly}
          accent="violet"
          titleOverride={group.bucketId}
          secondary={fiveHour}
        />
        {extraWindows.map((window) => (
          <SoulGemRing
            key={`agy-${subject.account}-${window.bucket_id}-${window.slot}`}
            window={window}
            accent="violet"
            titleOverride={group.bucketId}
          />
        ))}
      </div>
    );
  }
  return group.windows.map((window) => (
    <SoulGemRing
      key={`agy-${subject.account}-${window.bucket_id}-${window.slot}`}
      window={window}
      accent="violet"
      titleOverride={group.bucketId}
    />
  ));
}

export function GoogleAISubsCard({ subjects }: { subjects: Array<QuotaSubject> }) {
  const showAccount = subjects.length > 1;
  const label = agyPlugin.quotaLabel;

  return (
    <QuotaCardShell
      title={label}
      titleClassName="text-starlight-agy"
      titleIcon={<Sparkles className="size-4 text-starlight-arcane" />}
      subjects={subjects}
      mascotSrc="/mascot-gemini.png"
      mascotGlowFilter="drop-shadow(0 0 14px rgba(192, 132, 252, 0.55))"
    >
      {subjects.length === 0 ? (
        <p className="rounded-xl border border-dashed border-starlight-gold/25 px-3 py-4 text-center text-xs text-muted-foreground">
          No {label} quota observations yet.
        </p>
      ) : (
        subjects.map((subject) => {
          const groups = windowGroups(subject);
          const primaryGroups = groups.filter((group) => !/claude/i.test(group.bucketId));
          const secondaryGroups = groups.filter((group) => /claude/i.test(group.bucketId));
          const secondaryHasAlert = secondaryGroups.some((group) =>
            group.windows.some(
              (window) => window.status === "limited" || window.status === "unknown",
            ),
          );
          return (
            <div
              key={`${subject.source}-${subject.account}`}
              role={showAccount ? "group" : undefined}
              aria-label={showAccount ? subject.account : undefined}
              className={cn(
                "space-y-2",
                showAccount && "border-t border-starlight-gold/15 pt-3 first:border-t-0 first:pt-0",
              )}
            >
              {showAccount ? <SubjectMetaRow subject={subject} showAccount /> : null}
              <AttemptWarning attempt={subject.latest_attempt} />
              <AnomalyWarning subject={subject} />
              {groups.length === 0 ? (
                <p className="text-xs text-muted-foreground">No valid quota windows.</p>
              ) : (
                <div className="flex min-w-0 flex-col gap-2">
                  {primaryGroups.map((group) => renderBucketWindows(subject, group))}
                  {secondaryGroups.length > 0 ? (
                    <details
                      open={secondaryHasAlert || undefined}
                      className="rounded-lg border border-starlight-gold/15 bg-starlight-abyss/65 px-2.5 py-1.5 text-xs"
                    >
                      <summary className="cursor-pointer text-[11px] text-muted-foreground">
                        Other models ({secondaryGroups.length})
                      </summary>
                      <div className="mt-2 flex flex-col gap-2">
                        {secondaryGroups.map((group) => renderBucketWindows(subject, group))}
                      </div>
                    </details>
                  ) : null}
                </div>
              )}
            </div>
          );
        })
      )}
    </QuotaCardShell>
  );
}

export const agyClientDescriptor = {
  plugin: agyPlugin,
  overviewQuota: {
    slot: "quota-hero",
    order: 1,
    Component: GoogleAISubsCard,
  },
  usage: {
    order: 0,
    accent: {
      dot: "bg-starlight-arcane shadow-[0_0_8px_rgba(192,132,252,0.75)]",
      title: "text-starlight-lilac",
      accentLine: "from-starlight-arcane/60 via-starlight-violet/40 to-transparent",
    },
  },
  quotas: {
    order: 0,
    tabLabel: "Google",
  },
} satisfies SubscriptionClientDescriptor;
