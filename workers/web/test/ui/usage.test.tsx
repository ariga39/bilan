import type { MonthlyUsage, UsageRangeResponse } from "@bilan/shared";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UsageEntry, UsageSection } from "@bilan/ui";

import { usagePresentation } from "../../src/client-plugins";
import { buildPopulatedOverview, buildPopulatedRange } from "@/stories/fixtures";

afterEach(cleanup);

const usage: MonthlyUsage = {
  timezone: "Asia/Shanghai",
  month: "2026-11",
  bucket_attribution: "exact",
  bucket_attribution_note: null,
  latest_bucket_start: "2026-11-02T00:00:00Z",
  data_age_seconds: 120,
  is_stale: false,
  source_freshness: [
    {
      source: "codex",
      latest_bucket_start: "2026-11-02T00:00:00Z",
      data_age_seconds: 120,
      is_stale: false,
    },
    {
      source: "opencode",
      latest_bucket_start: "2026-11-01T18:00:00Z",
      data_age_seconds: 21_600,
      is_stale: true,
    },
  ],
  rows: [
    {
      source: "codex",
      accounting_basis: "debitmetre-audit-v1",
      unit_kind: "request",
      actor_kind: "machine",
      actor_id: "machine-a",
      model: "gpt-5",
      effort: "high",
      unit_count: 2,
      coverage_gaps: 0,
      input_tokens: 100,
      input_counted: 2,
      cached_tokens: 40,
      cached_counted: 2,
      uncached_tokens: 60,
      uncached_counted: 2,
      cache_write_tokens: 0,
      cache_write_counted: 2,
      output_tokens: 20,
      output_counted: 2,
      reasoning_tokens: 5,
      reasoning_counted: 2,
      is_partial: false,
      partial_columns: [],
    },
    {
      source: "codex",
      accounting_basis: "debitmetre-audit-v1",
      unit_kind: "request",
      actor_kind: "machine",
      actor_id: "machine-b",
      model: "gpt-5-mini",
      effort: "",
      unit_count: 3,
      coverage_gaps: 1,
      input_tokens: null,
      input_counted: 0,
      cached_tokens: null,
      cached_counted: 0,
      uncached_tokens: null,
      uncached_counted: 0,
      cache_write_tokens: null,
      cache_write_counted: 0,
      output_tokens: 30,
      output_counted: 2,
      reasoning_tokens: null,
      reasoning_counted: 0,
      is_partial: true,
      partial_columns: ["input_tokens", "cached_tokens", "uncached_tokens", "reasoning_tokens"],
    },
    {
      source: "opencode",
      accounting_basis: "orihsus-audit-v1",
      unit_kind: "request",
      actor_kind: "identity",
      actor_id: "laptop-key",
      model: "deepseek-chat",
      effort: "",
      unit_count: 2,
      coverage_gaps: 0,
      input_tokens: 120,
      input_counted: 2,
      cached_tokens: 80,
      cached_counted: 2,
      uncached_tokens: 40,
      uncached_counted: 2,
      cache_write_tokens: null,
      cache_write_counted: 0,
      output_tokens: 10,
      output_counted: 2,
      reasoning_tokens: 4,
      reasoning_counted: 2,
      is_partial: false,
      partial_columns: [],
    },
  ],
};

describe("Token usage dashboard section", () => {
  it.each(["24h", "7d"] as const)("shows each interval's estimate in the %s table", (window) => {
    const range = buildPopulatedRange("UTC", window);
    const series = range.series[0]!;
    const points = series.points.slice(0, 2).map((point, index) => ({
      ...point,
      valuation: { usd: index ? 11.7 : 0.4, priced: point.unit_count, missing: [] },
    }));
    render(
      <UsageSection
        presentations={usagePresentation}
        range={{ ...range, series: [{ ...series, points }] }}
        rangeWindow={window}
        timezone="UTC"
        onTimezoneChange={() => undefined}
        onWindowChange={() => undefined}
      />,
    );
    fireEvent.click(screen.getByText(window === "24h" ? "Hourly data (2)" : "Daily data (2)"));
    const table = within(screen.getByRole("table", { name: /Rolling detail/ }));
    fireEvent.click(table.getByRole("button", { name: "Est. API value" }));
    expect(within(table.getAllByRole("row")[1]!).getByText("$12")).toBeTruthy();
    expect(within(table.getAllByRole("row")[2]!).getByText("<$1")).toBeTruthy();
  });

  it("uses the server's valuations and unknown-model list for mixed totals", () => {
    const base = {
      ...usage.rows[2]!,
      input_tokens: 1_000_000,
      cached_tokens: 500_000,
      uncached_tokens: 500_000,
      output_tokens: 100_000,
    };
    const rows = ["opencode-go/deepseek-v4.1-flash", "deepseek-v4-flash", "deepseek-v4-pro"].map(
      (model, index) => ({
        ...base,
        model,
        valuation:
          index === 2
            ? { usd: null, priced: 0, missing: [model] }
            : { usd: 0.25, priced: base.unit_count, missing: [] },
      }),
    );
    render(
      <UsageSection
        presentations={usagePresentation}
        range={{ ...buildPopulatedRange("UTC", "7d"), rows }}
        timezone="UTC"
        onTimezoneChange={() => undefined}
      />,
    );
    expect(screen.getAllByText(/<\$1 subtotal/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/requests priced/)).toBeNull();
    expect(screen.getByText("Unpriced: deepseek-v4-pro")).toBeTruthy();
  });

  it("rounds the combined dollar estimate after adding the model usage", () => {
    const rows = ["machine-a", "machine-b"].map((actor_id) => ({
      ...usage.rows[0]!,
      model: "gpt-5-mini",
      actor_id,
      input_tokens: 0,
      cached_tokens: 0,
      output_tokens: 400_000,
      valuation: { usd: 0.8, priced: usage.rows[0]!.unit_count, missing: [] },
    }));
    render(
      <UsageSection
        presentations={usagePresentation}
        range={{ ...buildPopulatedRange("UTC", "7d"), rows }}
        timezone="UTC"
        onTimezoneChange={() => undefined}
      />,
    );
    expect(screen.getByText("Est. API value $2")).toBeTruthy();
    expect(screen.getAllByText("<$1")).toHaveLength(2);
  });

  it("shows zero dollars without a subtotal for excluded auto-review usage", () => {
    const row = {
      ...usage.rows[0]!,
      source: "codex",
      model: "codex-auto-review",
      unit_count: 3,
      valuation: { usd: 0, priced: 0, excluded: 3, missing: [] },
    };
    render(
      <UsageSection
        presentations={usagePresentation}
        range={{ ...buildPopulatedRange("UTC", "7d"), rows: [row], series: [] }}
        timezone="UTC"
        onTimezoneChange={() => undefined}
      />,
    );
    expect(screen.getByText("Est. API value $0")).toBeTruthy();
    expect(screen.queryByText(/subtotal/u)).toBeNull();
  });

  it("groups rolling usage across models or machines and sorts numeric totals", () => {
    const rows = [
      ...usage.rows,
      { ...usage.rows[0]!, actor_id: "machine-b", unit_count: 10, input_tokens: 200 },
    ];
    render(
      <UsageSection
        presentations={usagePresentation}
        range={{ ...buildPopulatedRange("UTC", "7d"), rows }}
        rangeWindow="7d"
        timezone="UTC"
        onTimezoneChange={() => undefined}
        onWindowChange={() => undefined}
      />,
    );
    const breakdown = within(screen.getByRole("group", { name: "Rolling breakdown summary" }));
    const table = () =>
      within(breakdown.getByRole("table", { name: /Usage breakdown for Codex/u }));
    expect(screen.getByRole("button", { name: "By machine" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(table().queryByText("gpt-5")).toBeNull();
    const machine = table().getByRole("row", { name: /machine-b/u });
    expect(within(machine).getByText("13")).toBeTruthy();
    expect(within(machine).getByText("200")).toBeTruthy();
    expect(within(machine).getAllByLabelText("2 of 13 requests metered")).toBeTruthy();
    fireEvent.click(within(machine).getByRole("button", { name: "Expand machine-b" }));
    expect(table().getByText("gpt-5")).toBeTruthy();
    expect(table().getByText("gpt-5-mini")).toBeTruthy();
    expect(breakdown.getByRole("columnheader", { name: "Identity / Model" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "By model" }));
    const model = table().getByRole("row", { name: /^gpt-5.*2 machines/u });
    expect(within(model).getByText("300")).toBeTruthy();
    const requests = table().getByRole("button", { name: "Requests" });
    fireEvent.click(requests);
    expect(table().getAllByRole("row")[1]).toBe(model);
    fireEvent.click(requests);
    expect(table().getAllByRole("row")[2]).toBe(model);
    expect(table().queryByText("machine-a")).toBeNull();
    fireEvent.click(within(model).getByRole("button", { name: "Expand gpt-5" }));
    const rowLabels = () =>
      table()
        .getAllByRole("row")
        .slice(1)
        .map((row) => within(row).getByText(/^(machine-[ab]|gpt-5(?:-mini)?)$/u).textContent);
    expect(rowLabels()).toEqual(["gpt-5-mini", "gpt-5", "machine-a", "machine-b"]);
    fireEvent.click(requests);
    expect(rowLabels()).toEqual(["gpt-5", "machine-b", "machine-a", "gpt-5-mini"]);
    fireEvent.click(table().getByRole("button", { name: "Input" }));
    fireEvent.click(table().getByRole("button", { name: "Input" }));
    expect(rowLabels()).toEqual(["gpt-5", "machine-a", "machine-b", "gpt-5-mini"]);
  });

  it("expands multiple efforts, shows a single effort inline, and collapses each source independently", () => {
    const rows = [
      ...usage.rows,
      { ...usage.rows[0]!, effort: "" },
      { ...usage.rows[0]!, model: "gpt-4", effort: "low" },
    ];
    render(
      <UsageSection
        presentations={usagePresentation}
        range={{ ...buildPopulatedRange("UTC", "24h"), rows }}
        timezone="UTC"
        onTimezoneChange={() => undefined}
      />,
    );
    const codex = within(screen.getByRole("table", { name: /Usage breakdown for Codex/u }));
    fireEvent.click(codex.getByRole("button", { name: "Expand all" }));
    expect(
      codex.getByRole("button", { name: "Collapse gpt-5" }).getAttribute("aria-expanded"),
    ).toBe("true");
    expect(codex.getByRole("row", { name: /^high/u })).toBeTruthy();
    expect(codex.getByRole("row", { name: /^—/u })).toBeTruthy();
    const single = within(codex.getByRole("row", { name: /gpt-4/u }));
    expect(single.getByText("low")).toBeTruthy();
    expect(single.queryByRole("button")).toBeNull();
    expect(
      within(codex.getByRole("row", { name: /gpt-5-mini/u })).queryByRole("button"),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Expand laptop-key" }).getAttribute("aria-expanded"),
    ).toBe("false");
    fireEvent.click(codex.getByRole("button", { name: "Collapse all" }));
    expect(codex.queryByText("gpt-5")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Detail" }));
    expect(screen.queryByRole("button", { name: "Expand all" })).toBeNull();
    expect(screen.getAllByRole("columnheader", { name: "Effort" })).toHaveLength(2);
  });

  it("groups downstream API tokens across upstream accounts and preserves the account view", () => {
    const base = usage.rows[2]!;
    const rows = [
      usage.rows[0]!,
      { ...base, account: "Go#1" },
      { ...base, account: "Go#2" },
      { ...base, account: "Go#2", actor_id: "desktop-key" },
    ];
    render(
      <UsageSection
        presentations={usagePresentation}
        range={{ ...buildPopulatedRange("UTC", "24h"), rows }}
        timezone="Asia/Shanghai"
        onTimezoneChange={() => undefined}
      />,
    );
    const summary = within(screen.getByRole("group", { name: "Rolling breakdown summary" }));
    fireEvent.click(screen.getByRole("button", { name: "By API token" }));
    const table = within(
      summary.getByLabelText("Usage breakdown for OpenCode Go · orihsus-audit-v1 · request"),
    );
    expect(summary.queryByText(/Go#|machine-a/u)).toBeNull();
    expect(table.getByText("API token / Model")).toBeTruthy();
    const laptop = within(table.getByRole("row", { name: /laptop-key/u }));
    expect(laptop.getByText("4")).toBeTruthy();
    expect(laptop.getByText("240")).toBeTruthy();
    expect(within(table.getByRole("row", { name: /desktop-key/u })).getByText("120")).toBeTruthy();
    fireEvent.click(table.getByRole("button", { name: "Expand laptop-key" }));
    expect(
      within(table.getByRole("row", { name: /deepseek-chat/u })).getByText("240"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "By machine" }));
    expect(summary.getAllByText("laptop-key")).toHaveLength(2);
    expect(summary.getByText("machine-a")).toBeTruthy();
  });

  it("separates platform rolling breakdowns with partial counters and without Today or Daily charts", () => {
    render(
      <UsageSection
        presentations={usagePresentation}
        range={{ ...buildPopulatedRange("UTC", "24h"), rows: usage.rows }}
        timezone="Asia/Shanghai"
        onTimezoneChange={() => undefined}
      />,
    );

    expect(screen.getByText("Token usage")).toBeTruthy();
    expect(screen.getByLabelText<HTMLSelectElement>("Timezone").value).toBe("Asia/Shanghai");
    expect(screen.queryByLabelText("Month")).toBeNull();
    expect(screen.getByText("Rolling breakdown · 24h")).toBeTruthy();

    // Today and duplicate Daily requests charts are intentionally absent from /usage.
    expect(screen.queryByText(/^Today · /u)).toBeNull();
    expect(screen.queryByText("Daily requests")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Detail" }));
    const codexTable = screen.getByLabelText(
      "Usage breakdown for Codex · debitmetre-audit-v1 · request",
    );
    const openCodeTable = screen.getByLabelText(
      "Usage breakdown for OpenCode Go · orihsus-audit-v1 · request",
    );
    expect(codexTable).toBeTruthy();
    expect(openCodeTable).toBeTruthy();
    expect(within(codexTable).getByText("machine-a")).toBeTruthy();
    expect(within(codexTable).getByText("machine-b")).toBeTruthy();
    expect(within(codexTable).getByText("gpt-5")).toBeTruthy();
    expect(within(codexTable).getByText("high")).toBeTruthy();
    expect(within(codexTable).getByText("Machine")).toBeTruthy();
    expect(within(openCodeTable).getByText("laptop-key")).toBeTruthy();
    expect(within(openCodeTable).getByText("deepseek-chat")).toBeTruthy();
    expect(within(openCodeTable).getByText("Identity")).toBeTruthy();
    expect(screen.getAllByText("OpenCode Go").length).toBeGreaterThan(0);

    // Freshness is scoped per source, so fresh Codex cannot hide delayed OpenCode Go.

    // NULL stays absent (— with Not reported label); explicit zero stays 0; coverage is quiet text.
    expect(within(codexTable).getAllByLabelText("Not reported").length).toBeGreaterThan(0);
    expect(within(codexTable).getAllByText("0").length).toBeGreaterThan(0);
    expect(screen.queryByText("Partial")).toBeNull();
    expect(screen.getAllByText(/metered/u).length).toBeGreaterThan(0);
  });

  it("uses coverage gaps for Go's overall caption while optional columns keep their coverage", () => {
    const optionalUsage: MonthlyUsage = {
      timezone: "Asia/Shanghai",
      month: "2026-11",
      bucket_attribution: "exact",
      bucket_attribution_note: null,
      latest_bucket_start: "2026-11-02T00:00:00Z",
      data_age_seconds: 120,
      is_stale: false,
      source_freshness: [
        {
          source: "opencode",
          latest_bucket_start: "2026-11-02T00:00:00Z",
          data_age_seconds: 120,
          is_stale: false,
        },
      ],
      rows: [
        {
          source: "opencode",
          accounting_basis: "orihsus-audit-v1",
          unit_kind: "request",
          actor_kind: "identity",
          actor_id: "laptop-key",
          model: "deepseek-chat",
          effort: "",
          unit_count: 3,
          coverage_gaps: 1,
          input_tokens: 300,
          input_counted: 3,
          cached_tokens: 100,
          cached_counted: 3,
          uncached_tokens: 200,
          uncached_counted: 3,
          cache_write_tokens: null,
          cache_write_counted: 0,
          output_tokens: 30,
          output_counted: 3,
          reasoning_tokens: 10,
          reasoning_counted: 1,
          is_partial: true,
          partial_columns: ["reasoning_tokens"],
        },
      ],
    };

    render(
      <UsageSection
        presentations={usagePresentation}
        range={{ ...buildPopulatedRange("UTC", "24h"), rows: optionalUsage.rows }}
        timezone="Asia/Shanghai"
        onTimezoneChange={() => undefined}
      />,
    );

    // Gaps cover the required counters: 2 of 3 inference requests are metered.
    expect(screen.getAllByText("66.7% metered · 1 gap").length).toBeGreaterThan(0);
    // The optional reasoning column still reports its own 1-of-3 coverage.
    expect(screen.getAllByText("1/3").length).toBeGreaterThan(0);
  });

  it("formats large token totals compactly by default and switches to exact numbers across charts and breakdown", () => {
    const bigUsage: MonthlyUsage = {
      ...usage,
      rows: [
        {
          ...usage.rows[0]!,
          unit_count: 87_467,
          input_tokens: 11_332_976_155,
          input_counted: 86_212,
          output_tokens: 20_763_309,
          output_counted: 86_212,
        },
      ],
    };
    const rolling = buildPopulatedRange("Asia/Shanghai", "24h");
    render(
      <UsageSection
        presentations={usagePresentation}
        range={{ ...rolling, rows: bigUsage.rows }}
        rangeWindow="24h"
        timezone="Asia/Shanghai"
        onTimezoneChange={() => undefined}
        onWindowChange={() => undefined}
      />,
    );

    const breakdownSummary = screen.getByRole("group", { name: "Rolling breakdown summary" });
    expect(within(breakdownSummary).getAllByText("11.3B").length).toBeGreaterThan(0);
    expect(within(breakdownSummary).getAllByText("20.8M").length).toBeGreaterThan(0);
    expect(within(breakdownSummary).getAllByText("87.5K").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Exact" }));
    expect(within(breakdownSummary).getAllByText("11,332,976,155").length).toBeGreaterThan(0);
    expect(within(breakdownSummary).getAllByText("20,763,309").length).toBeGreaterThan(0);
    expect(within(breakdownSummary).getAllByText("87,467").length).toBeGreaterThan(0);
  });

  it("reports timezone changes to the dashboard", () => {
    const onTimezoneChange = vi.fn();

    render(
      <UsageSection
        presentations={usagePresentation}
        timezone="Asia/Shanghai"
        onTimezoneChange={onTimezoneChange}
      />,
    );

    fireEvent.change(screen.getByLabelText("Timezone"), { target: { value: "UTC" } });
    expect(onTimezoneChange).toHaveBeenCalledWith("UTC");
  });

  it("shows an explicit empty state for an empty rolling window without inventing token totals", () => {
    render(
      <UsageSection
        presentations={usagePresentation}
        range={{ ...buildPopulatedRange("UTC", "30d"), rows: [], series: [] }}
        timezone="UTC"
        onTimezoneChange={() => undefined}
      />,
    );

    expect(screen.getByText("Rolling breakdown · 30d")).toBeTruthy();
    expect(screen.getByText("No token usage for this range")).toBeTruthy();
    expect(screen.queryByText(/^0$/u)).toBeNull();
  });

  it("discloses approximate hour-bucket boundaries once at the top for non-whole-hour offsets", () => {
    const note =
      "Hourly UTC buckets are attributed by bucket_start. Asia/Kolkata has a non-whole-hour UTC offset, so month and day boundaries are approximate.";

    render(
      <UsageSection
        presentations={usagePresentation}
        range={{
          ...buildPopulatedRange("Asia/Kolkata", "24h"),
          bucket_attribution: "approximate",
          bucket_attribution_note: note,
        }}
        rangeWindow="24h"
        timezone="Asia/Kolkata"
        onTimezoneChange={() => undefined}
        onWindowChange={() => undefined}
      />,
    );

    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.getByRole("option", { name: "Asia/Kolkata (UTC+5:30)" })).toBeTruthy();
    expect(screen.getByText(/Approximate bucket boundaries/u)).toBeTruthy();
    expect(screen.getByText(/Asia\/Kolkata has a non-whole-hour/u)).toBeTruthy();
  });

  it("hides the breakdown when rolling usage fails", () => {
    render(
      <UsageSection
        presentations={usagePresentation}
        range={null}
        rangeWindow="24h"
        timezone="Asia/Shanghai"
        rangeError="Rolling usage could not be loaded."
        onTimezoneChange={() => undefined}
        onWindowChange={() => undefined}
      />,
    );

    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("Rolling usage could not be loaded.")).toBeTruthy();
    expect(screen.queryByText("Usage could not be loaded")).toBeNull();
  });

  it("lists monthly unpriced models and links to the selected usage route", () => {
    const onOpenUsage = vi.fn();
    const overview = buildPopulatedOverview("UTC", "2026-11");
    overview.usage = {
      ...overview.usage,
      rows: [
        ...overview.usage.rows,
        {
          ...overview.usage.rows[0]!,
          model: "gpt-unlisted",
          valuation: { usd: null, priced: 0, missing: ["gpt-unlisted"] },
        },
      ],
    };
    render(
      <UsageEntry
        overview={overview}
        href="/usage/24h?tz=UTC"
        onOpenUsage={onOpenUsage}
        presentations={usagePresentation}
      />,
    );

    const link = screen.getByRole("link", { name: /Open rolling usage/u });
    expect(link.getAttribute("href")).toBe("/usage/24h?tz=UTC");
    fireEvent.click(link);
    expect(onOpenUsage).toHaveBeenCalled();
    expect(screen.getByText(/This month · November 2026/u)).toBeTruthy();
    expect(screen.getByText(/Today 2026-11-27/u)).toBeTruthy();
    expect(screen.getByText("Unpriced: gpt-unlisted")).toBeTruthy();
  });

  it("shows rolling requests, token and cache trends alongside rolling breakdown", () => {
    const onWindowChange = vi.fn();
    const rolling = buildPopulatedRange("Asia/Shanghai", "24h");

    render(
      <UsageSection
        presentations={usagePresentation}
        range={rolling}
        rangeWindow="24h"
        timezone="Asia/Shanghai"
        onTimezoneChange={() => undefined}
        onWindowChange={onWindowChange}
      />,
    );

    expect(screen.getByText("Rolling usage")).toBeTruthy();

    const selector = screen.getByRole("group", { name: "Rolling usage window" });
    expect(within(selector).getByRole("button", { name: "24h" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(within(selector).getByRole("button", { name: "7d" }));
    expect(onWindowChange).toHaveBeenCalledWith("7d");

    expect(
      screen.getByRole("img", {
        name: "Requests trend for Codex · debitmetre-audit-v1 · request",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: "Input tokens trend for Codex · debitmetre-audit-v1 · request",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: "Output tokens trend for Codex · debitmetre-audit-v1 · request",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: "Cache hit rate trend for Codex · debitmetre-audit-v1 · request",
      }),
    ).toBeTruthy();

    const codex = screen.getByRole("group", {
      name: "Rolling usage for Codex · debitmetre-audit-v1 · request",
    });
    expect(within(codex).getAllByLabelText(/Cache hit rate \d/u).length).toBeGreaterThan(0);

    // Rolling breakdown remains visible below the rolling interval.
    expect(screen.getByText("Rolling breakdown · 24h")).toBeTruthy();
  });

  it("keeps missing cache coverage unavailable while a measured zero stays 0%", () => {
    const base = buildPopulatedRange("UTC", "24h");
    const codex = base.series[0]!;
    const openCode = base.series[1]!;
    const missing: UsageRangeResponse = {
      ...base,
      series: [
        {
          ...codex,
          totals: {
            ...codex.totals,
            cache_hit_rate: null,
            cached_tokens: null,
            cached_counted: 0,
            unit_count: codex.totals.unit_count + 1,
          },
          points: codex.points.map((point) => ({ ...point, cache_hit_rate: null })),
        },
        {
          ...openCode,
          totals: { ...openCode.totals, cache_hit_rate: 0, cached_tokens: 0 },
          points: openCode.points.map((point) => ({ ...point, cache_hit_rate: 0 })),
        },
      ],
    };

    render(
      <UsageSection
        presentations={usagePresentation}
        range={missing}
        rangeWindow="24h"
        timezone="UTC"
        onTimezoneChange={() => undefined}
        onWindowChange={() => undefined}
      />,
    );

    const codexGroup = screen.getByRole("group", {
      name: "Rolling usage for Codex · debitmetre-audit-v1 · request",
    });
    expect(
      within(codexGroup).getAllByLabelText("Cache hit rate unavailable").length,
    ).toBeGreaterThan(0);
    expect(within(codexGroup).getAllByText(/^\d+\/\d+$/u).length).toBeGreaterThan(0);

    const openCodeGroup = screen.getByRole("group", {
      name: "Rolling usage for OpenCode Go · orihsus-audit-v1 · request",
    });
    expect(within(openCodeGroup).getByLabelText("Cache hit rate 0%")).toBeTruthy();
  });

  it("shows an explicit empty rolling interval without inventing usage", () => {
    render(
      <UsageSection
        presentations={usagePresentation}
        range={{ ...buildPopulatedRange("UTC", "7d"), rows: [], series: [] }}
        rangeWindow="7d"
        timezone="UTC"
        onTimezoneChange={() => undefined}
        onWindowChange={() => undefined}
      />,
    );

    expect(screen.getByText(/No usage in this rolling last 7 days range/u)).toBeTruthy();
    expect(screen.getByText("Rolling breakdown · 7d")).toBeTruthy();
  });
});
