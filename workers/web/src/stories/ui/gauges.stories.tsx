import type { Meta, StoryObj } from "@storybook/react-vite";

import type { QuotaWindow } from "@bilan/shared";
import { DiamondManaRow, SoulGemRing } from "@bilan/ui";

const meta = {
  title: "UI/Quota/Gauges",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function quotaWindow(
  label: string,
  remaining: number | null,
  status: QuotaWindow["status"] = "ok",
  overrides: Partial<QuotaWindow> = {},
): QuotaWindow {
  return {
    bucket_id: "fixture-pool",
    slot: label,
    label,
    used_percent: remaining === null ? null : 100 - remaining,
    remaining_percent: remaining,
    status,
    resets_at: "2026-11-28T12:00:00Z",
    reset_in_seconds: 86_400,
    window_duration_mins: 10_080,
    ...overrides,
  };
}

export const SoulGemRingStates: Story = {
  render: () => (
    <div className="grid max-w-5xl gap-3 lg:grid-cols-2">
      <SoulGemRing window={quotaWindow("healthy", 85)} />
      <SoulGemRing window={quotaWindow("low", 32)} />
      <SoulGemRing window={quotaWindow("critical", 8)} />
      <SoulGemRing window={quotaWindow("limited", 0, "limited")} />
      <SoulGemRing window={quotaWindow("cooldown", 40, "cooldown")} />
      <SoulGemRing window={quotaWindow("unknown", null, "unknown")} />
      <SoulGemRing
        window={quotaWindow("missing-reset", 58, "ok", {
          resets_at: null,
          reset_in_seconds: null,
        })}
      />
      <SoulGemRing
        window={quotaWindow("weekly", 74)}
        accent="violet"
        titleOverride="Gemini Models"
        secondary={quotaWindow("5h", 46, "ok", { slot: "5h", window_duration_mins: 300 })}
      />
    </div>
  ),
};

const PLAYGROUND_STATUSES = ["ok", "limited", "cooldown", "unknown"] as const;

interface SoulGemRingPlaygroundArgs {
  remaining_percent: number | null;
  status: (typeof PLAYGROUND_STATUSES)[number];
  accent: "teal" | "violet";
}

export const SoulGemRingPlayground: StoryObj<SoulGemRingPlaygroundArgs> = {
  args: { remaining_percent: 72, status: "ok", accent: "teal" },
  argTypes: {
    remaining_percent: { control: { type: "range", min: 0, max: 100, step: 1 } },
    status: { control: "select", options: PLAYGROUND_STATUSES },
    accent: { control: "select", options: ["teal", "violet"] },
  },
  render: ({ remaining_percent, status, accent }) => (
    <div className="max-w-xl">
      <SoulGemRing window={quotaWindow("playground", remaining_percent, status)} accent={accent} />
    </div>
  ),
};

export const DiamondManaRowStates: Story = {
  render: () => (
    <div className="grid max-w-5xl gap-3 lg:grid-cols-2">
      <DiamondManaRow window={quotaWindow("normal", 78)} />
      <DiamondManaRow window={quotaWindow("low", 25)} />
      <DiamondManaRow window={quotaWindow("critical", 5)} />
      <DiamondManaRow window={quotaWindow("limited", 0, "limited")} />
      <DiamondManaRow
        window={quotaWindow("missing-reset", 63, "ok", {
          resets_at: null,
          reset_in_seconds: null,
        })}
      />
    </div>
  ),
};
