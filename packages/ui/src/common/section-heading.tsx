import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

export function PageHeading({ icon: Icon, title }: { icon: LucideIcon; title: string }) {
  return (
    <h2
      style={{ fontFamily: "var(--font-display)" }}
      className="flex items-center gap-2 text-sm font-semibold tracking-[0.1em] text-starlight-parchment sm:text-base"
    >
      <span className="flex size-6 items-center justify-center rounded-full border border-pink-300/40 bg-pink-400/15 text-pink-200">
        <Icon className="size-3.5" aria-hidden="true" />
      </span>
      {title}
    </h2>
  );
}

export function SectionLabel({
  icon: Icon,
  title,
  meta,
}: {
  icon: LucideIcon;
  title: string;
  meta?: ReactNode;
}) {
  return (
    <div className="mb-2.5 flex flex-wrap items-center gap-2">
      <h2
        style={{ fontFamily: "var(--font-display)" }}
        className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.16em] text-starlight-gold"
      >
        <Icon className="size-3.5" aria-hidden="true" />
        {title}
      </h2>
      <span
        aria-hidden="true"
        className="h-px flex-1 bg-gradient-to-r from-starlight-gold/35 via-starlight-rose/25 to-transparent"
      />
      {meta ? <div className="text-xs text-muted-foreground">{meta}</div> : null}
      <span aria-hidden="true" className="text-[10px] text-starlight-gold/65">
        ☽ ✦
      </span>
    </div>
  );
}
