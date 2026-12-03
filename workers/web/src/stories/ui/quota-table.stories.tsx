import type { Meta, StoryObj } from "@storybook/react-vite";

import { Badge, QuotaTable, formatPercent, resetLabel } from "@bilan/ui";

import { quotaHistoryFixture } from "../quota-fixtures";

const meta = {
  title: "UI/Quota/QuotaTable",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const resets = quotaHistoryFixture(
  { source: "agy", range: "30d", window: "7d" },
  "mid-cycle",
).resets;

const columns = ["Detected", "Account & pool", "Event", "Remaining", "Reset time"];

export const Populated: Story = {
  render: () => (
    <div className="max-w-5xl">
      <QuotaTable label="Reset events table" columns={columns}>
        {resets.map((reset) => (
          <tr
            key={`${reset.account}-${reset.detected_at}-${reset.kind}`}
            className="border-t border-starlight-gold/10 transition-colors hover:bg-starlight-violet/10"
          >
            <td className="px-3 py-2 whitespace-nowrap font-mono text-[11px]">
              {reset.detected_at}
            </td>
            <td className="min-w-36 px-3 py-2">
              {reset.account} · {reset.bucket_id} · {reset.slot}
            </td>
            <td className="px-3 py-2 whitespace-nowrap">
              <Badge
                variant="outline"
                className={
                  reset.kind === "scheduled_reset" ? "text-starlight-gold" : "text-starlight-blush"
                }
              >
                {resetLabel(reset)}
              </Badge>
            </td>
            <td className="px-3 py-2 whitespace-nowrap font-mono text-[11px]">
              {formatPercent(reset.before_remaining_percent)} →{" "}
              {formatPercent(reset.after_remaining_percent)}
            </td>
            <td className="px-3 py-2 whitespace-nowrap font-mono text-[11px]">
              {reset.before_resets_at ?? "—"} → {reset.after_resets_at ?? "—"}
            </td>
          </tr>
        ))}
      </QuotaTable>
    </div>
  ),
};

export const EmptyRow: Story = {
  render: () => (
    <div className="max-w-5xl">
      <QuotaTable label="Reset events table" columns={columns}>
        <tr className="border-t border-starlight-gold/10">
          <td colSpan={columns.length} className="px-3 py-6 text-center text-muted-foreground">
            No reset events
          </td>
        </tr>
      </QuotaTable>
    </div>
  ),
};
