import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Button,
} from "@bilan/ui";

const meta = {
  title: "UI/Primitives/Card",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Card className="max-w-md">
      <CardHeader>
        <CardTitle>Quota window</CardTitle>
        <CardDescription>
          Standard card composition with header, content, and footer.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 text-sm text-muted-foreground">
        <p>Card surfaces use the shared grimoire border and corner ornaments.</p>
        <p>Description text stays on the muted foreground token.</p>
      </CardContent>
      <CardFooter className="border-t">
        <Button size="sm" variant="outline">
          Footer action
        </Button>
      </CardFooter>
    </Card>
  ),
};
