import { Slot } from "@radix-ui/react-slot";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";

export function SelectPillGroup({
  label,
  as: Group = "div",
  children,
}: {
  label: string;
  as?: "div" | "nav";
  children: ReactNode;
}) {
  return (
    <Group
      aria-label={label}
      role={Group === "div" ? "group" : undefined}
      className="inline-flex min-h-8 w-fit flex-wrap items-center gap-y-1 rounded-full border border-starlight-gold/30 bg-starlight-night/90 p-0.5 text-xs"
    >
      {children}
    </Group>
  );
}

export function SelectPill({
  selected,
  children,
  title,
  onClick,
  asChild = false,
}: {
  selected: boolean;
  children: ReactNode;
  title?: string | undefined;
  onClick?: () => void;
  asChild?: boolean;
}) {
  const className = cn(
    "rounded-full px-2.5 py-0.5 text-xs whitespace-nowrap transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    selected
      ? "bg-gradient-to-r from-starlight-rose to-starlight-violet font-medium text-white shadow-[0_0_12px_rgba(244,114,182,0.45)]"
      : "text-muted-foreground hover:text-foreground",
  );
  if (asChild) {
    return <Slot className={className}>{children}</Slot>;
  }
  return (
    <button
      type="button"
      className={className}
      aria-pressed={selected}
      title={title}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function SelectPills<T extends string>({
  label,
  values,
  current,
  onChange,
}: {
  label: string;
  values: ReadonlyArray<T | { value: T; label?: string; title?: string }>;
  current: T;
  onChange: (value: T) => void;
}) {
  return (
    <SelectPillGroup label={label}>
      {values.map((item) => {
        const { value, label = value, title } = typeof item === "string" ? { value: item } : item;
        return (
          <SelectPill
            key={value}
            selected={current === value}
            title={title}
            onClick={() => onChange(value)}
          >
            {label}
          </SelectPill>
        );
      })}
    </SelectPillGroup>
  );
}
