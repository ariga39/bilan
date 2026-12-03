import { isFiveHourWindow, isWeeklyWindow, subscriptionPlugin } from "@bilan/shared";
import type { QuotaSubject, QuotaWindow } from "@bilan/shared";
import { Sparkles } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { formatAge, formatDateTime } from "@/lib/format";
import { subjectLowestRemaining, windowGroups } from "@/lib/quota";
import { cn } from "@/lib/utils";

import { AttemptWarning, AnomalyWarning, QuotaCardShell, SubjectMetaRow } from "./quota-card-shell";
import { DiamondManaRow, SoulGemRing } from "./quota-gauges";

function quotaLabel(source: string, fallback: string): string {
  return subscriptionPlugin(source)?.quotaLabel ?? fallback;
}

export function ChatGPTSubsCard({ subjects }: { subjects: Array<QuotaSubject> }) {
  const showAccount = subjects.length > 1;
  const label = quotaLabel("codex", "ChatGPT Subs");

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
  const label = quotaLabel("agy", "Google AI Subs");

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
  const label = quotaLabel("opencode", "OpenCode Go");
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
