import type { QuotaSubject } from "@bilan/shared";
import {
  AttemptWarning,
  AnomalyWarning,
  QuotaCardShell,
  SoulGemRing,
  SubjectMetaRow,
  cn,
} from "@bilan/ui";
import type { SubscriptionClientDescriptor } from "@bilan/ui";
import { Sparkles } from "lucide-react";

import { codexPlugin } from "./index";

export function ChatGPTSubsCard({ subjects }: { subjects: Array<QuotaSubject> }) {
  const showAccount = subjects.length > 1;
  const label = codexPlugin.quotaLabel;

  return (
    <QuotaCardShell
      title={label}
      titleClassName="text-starlight-codex"
      titleIcon={<Sparkles className="size-4 text-starlight-codex-soft" />}
      subjects={subjects}
      mascotSrc="/mascot-chatgpt.png"
      mascotGlowFilter="drop-shadow(0 0 14px rgba(226, 232, 240, 0.5))"
    >
      {subjects.length === 0 ? (
        <p className="rounded-xl border border-dashed border-starlight-gold/25 px-3 py-4 text-center text-xs text-muted-foreground">
          No {label} quota observations yet.
        </p>
      ) : (
        subjects.map((subject) => {
          const windows = subject.latest_valid?.windows ?? [];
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
              {windows.length === 0 ? (
                <p className="text-xs text-muted-foreground">No valid quota windows.</p>
              ) : (
                <div className="flex min-w-0 flex-col gap-2">
                  {windows.map((window) => (
                    <SoulGemRing
                      key={`codex-${subject.account}-${window.bucket_id}-${window.slot}`}
                      window={window}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })
      )}
    </QuotaCardShell>
  );
}

export const codexClientDescriptor = {
  plugin: codexPlugin,
  overviewQuota: {
    slot: "quota-hero",
    order: 0,
    Component: ChatGPTSubsCard,
  },
  usage: {
    order: 1,
    accent: {
      dot: "bg-starlight-blush shadow-[0_0_8px_rgba(244,114,182,0.75)]",
      title: "text-starlight-codex",
      accentLine: "from-starlight-rose/60 via-starlight-violet/45 to-transparent",
    },
  },
  quotas: {
    order: 1,
    tabLabel: "ChatGPT",
  },
} satisfies SubscriptionClientDescriptor;
