import type { QuotaAttempt, QuotaSubject } from "@bilan/shared";
import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "../primitives/badge";
import { Card, CardContent, CardHeader, CardTitle } from "../primitives/card";
import { formatAge, formatDateTime } from "../lib/format";
import { cn } from "../lib/utils";

import { CharacterCutout } from "./gauges";

export function AttemptWarning({ attempt }: { attempt: QuotaAttempt | null }) {
  if (attempt === null || attempt.status === "ok") {
    return null;
  }
  return (
    <p
      className={cn(
        "rounded-lg border px-2.5 py-1.5 text-xs",
        attempt.status === "error"
          ? "border-rose-400/40 bg-rose-500/15 text-rose-200"
          : "border-amber-400/40 bg-amber-500/15 text-amber-200",
      )}
    >
      {attempt.status === "error" ? "Latest attempt failed" : "Latest attempt was empty"} ·{" "}
      {formatDateTime(attempt.sampled_at)}
      {attempt.error_summary ? ` · ${attempt.error_summary}` : null}
    </p>
  );
}

export function AnomalyWarning({ subject }: { subject: QuotaSubject }) {
  const anomalies = [
    ...subject.anomalies,
    ...(subject.latest_valid?.time_anomaly ? [subject.latest_valid] : []),
  ];
  if (anomalies.length === 0) {
    return null;
  }
  return (
    <p className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1.5 text-xs text-amber-200">
      <TriangleAlert className="mr-1 inline size-3.5" />
      Clock anomaly:{" "}
      {anomalies
        .map(
          (anomaly) =>
            `${anomaly.time_anomaly ?? "unspecified"} at ${formatDateTime(anomaly.sampled_at)}`,
        )
        .join("; ")}
    </p>
  );
}

export function SubjectMetaRow({
  subject,
  showAccount,
}: {
  subject: QuotaSubject;
  showAccount: boolean;
}) {
  const valid = subject.latest_valid;
  if (!showAccount && !valid?.is_stale && valid === null) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
      <div className="flex min-w-0 items-center gap-1.5">
        {showAccount ? (
          <span className="truncate font-mono text-xs font-medium text-starlight-lilac">
            {subject.account}
          </span>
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
        <span className="text-muted-foreground" title={formatDateTime(valid.sampled_at)}>
          ✦ {formatAge(valid.sample_age_seconds)}
        </span>
      ) : null}
    </div>
  );
}

function DefaultHeaderMeta({ subjects }: { subjects: Array<QuotaSubject> }) {
  const showAccount = subjects.length > 1;
  const singleValid = subjects.length === 1 ? (subjects[0]?.latest_valid ?? null) : null;
  if (showAccount) {
    return <p className="mt-0.5 text-[11px] text-muted-foreground">{subjects.length} accounts</p>;
  }
  if (!singleValid) {
    return null;
  }
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
      {singleValid.is_stale ? (
        <Badge
          variant="outline"
          className="rounded-full border-amber-400/40 bg-amber-500/15 px-2 py-0 text-[10px] text-amber-200"
        >
          Stale
        </Badge>
      ) : null}
      <span title={formatDateTime(singleValid.sampled_at)}>
        ✦ {formatAge(singleValid.sample_age_seconds)}
      </span>
    </div>
  );
}

export function QuotaCardShell({
  title,
  titleIcon,
  titleClassName,
  subjects,
  mascotSrc,
  mascotGlowFilter,
  headerMeta,
  cardClassName,
  contentClassName,
  children,
}: {
  title: string;
  titleIcon: ReactNode;
  titleClassName: string;
  subjects: Array<QuotaSubject>;
  mascotSrc: string;
  mascotGlowFilter: string;
  headerMeta?: ReactNode;
  cardClassName?: string;
  contentClassName?: string;
  children: ReactNode;
}) {
  const hasAccountRowAboveFirstCard = headerMeta === undefined && subjects.length > 1;
  return (
    <Card className={cn("relative min-w-0 gap-0 overflow-visible py-4", cardClassName)}>
      <CardHeader className="relative pt-3 pl-4 pr-34 pb-3 sm:pt-4 sm:pr-42">
        <CharacterCutout
          src={mascotSrc}
          glowFilter={mascotGlowFilter}
          className={cn(
            "absolute right-2 z-20 h-32 w-32 sm:right-3 sm:h-36 sm:w-36",
            hasAccountRowAboveFirstCard ? "-bottom-7" : "bottom-0",
          )}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle
              style={{ fontFamily: "var(--font-display)" }}
              className={cn("flex items-center gap-2 text-sm tracking-wide", titleClassName)}
            >
              {titleIcon}
              {title}
            </CardTitle>
            {headerMeta ?? <DefaultHeaderMeta subjects={subjects} />}
          </div>
        </div>
      </CardHeader>
      <CardContent className={cn("space-y-3 px-4 pt-0", contentClassName)}>{children}</CardContent>
    </Card>
  );
}
