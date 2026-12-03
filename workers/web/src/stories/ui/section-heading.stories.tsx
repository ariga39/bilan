import type { Meta, StoryObj } from "@storybook/react-vite";
import { Activity, BarChart3 } from "lucide-react";

import { PageHeading, SectionLabel } from "@bilan/ui";

const meta = {
  title: "UI/Common/Headings",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <div className="max-w-3xl space-y-6">
      <PageHeading icon={BarChart3} title="Token usage" />
      <SectionLabel icon={Activity} title="Collectors" />
      <SectionLabel
        icon={Activity}
        title="Collectors with meta"
        meta={<span>3 healthy · newest sample 5 min ago</span>}
      />
    </div>
  ),
};
