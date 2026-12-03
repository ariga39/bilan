import type { Meta, StoryObj } from "@storybook/react-vite";

import type { OverviewResponse, ProducerHealth } from "@bilan/shared";
import { HealthSummary } from "@bilan/ui";

import { buildPopulatedOverview, FIXTURE_MONTH } from "../fixtures";

const meta = {
  title: "UI/Common/HealthSummary",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const populated = buildPopulatedOverview("UTC", FIXTURE_MONTH);

function needsAttention(producer: ProducerHealth): boolean {
  return (
    producer.is_stale ||
    producer.last_status === "error" ||
    (producer.expected_interval_seconds > 0 && producer.last_heartbeat_at === null)
  );
}

const neverProducer: ProducerHealth = {
  producer_id: "push-never",
  display_name: "Never collector",
  mode: "push",
  expected_interval_seconds: 1800,
  last_heartbeat_at: null,
  last_attempt_at: null,
  last_status: null,
  last_error: null,
  heartbeat_age_seconds: null,
  is_stale: true,
};

function withProducers(producers: Array<ProducerHealth>): OverviewResponse {
  return { ...populated, producers };
}

export const States: Story = {
  render: () => (
    <div className="max-w-5xl space-y-5">
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">All healthy</h3>
        <HealthSummary
          overview={withProducers(populated.producers.filter((p) => !needsAttention(p)))}
        />
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-starlight-parchment">
          Error / stale / never reported
        </h3>
        <HealthSummary
          overview={withProducers([
            ...populated.producers.filter((p) => needsAttention(p)),
            neverProducer,
          ])}
        />
      </div>
    </div>
  ),
};
