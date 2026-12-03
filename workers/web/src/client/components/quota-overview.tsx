import type { QuotaResponse } from "@bilan/shared";

import { overviewQuotaDescriptors } from "@/plugins/subscriptions";

export function QuotaOverview({ quota }: { quota: QuotaResponse }) {
  const heroes = overviewQuotaDescriptors("quota-hero");
  const wides = overviewQuotaDescriptors("quota-wide");
  const renderCard = (descriptor: ReturnType<typeof overviewQuotaDescriptors>[number]) => {
    const { Component } = descriptor.overviewQuota;
    return (
      <Component
        key={descriptor.plugin.id}
        subjects={quota.subjects.filter((subject) => subject.source === descriptor.plugin.id)}
      />
    );
  };

  return (
    <div className="space-y-3.5">
      <div className="mt-14 grid gap-x-4 gap-y-16 sm:mt-16 lg:grid-cols-2 lg:gap-y-4">
        {heroes.map(renderCard)}
      </div>
      {wides.map(renderCard)}
    </div>
  );
}
