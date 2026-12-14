import { dashboardQuotaSubjects } from "@bilan/shared";
import { subscriptionPlugin } from "../../src/plugins";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { OpenCodeOverview } from "@bilan/opencode/ui";
import type { QuotaSubject } from "@bilan/shared";

import {
  MaskedRepo,
  MaskedRepoMobile,
  RepoValuation,
  RepoValuationMobile,
} from "@/stories/Activity.stories";
import { AgyStates } from "@/stories/providers/agy.stories";
import { CodexStates } from "@/stories/providers/codex.stories";
import { DeepSeekStates } from "@/stories/providers/deepseek.stories";
import { Mobile as AgyMobile } from "@/stories/providers/agy.stories";
import { Mobile as CodexMobile } from "@/stories/providers/codex.stories";
import { Mobile as DeepSeekMobile } from "@/stories/providers/deepseek.stories";
import { Mobile as OpenCodeMobile } from "@/stories/providers/opencode.stories";
import { Mobile as OpenRouterMobile } from "@/stories/providers/openrouter.stories";
import { OpenCodeStates } from "@/stories/providers/opencode.stories";
import { OpenRouterStates } from "@/stories/providers/openrouter.stories";
import { QuotaCardShellStates } from "@/stories/ui/card-shell.stories";
import { QuotaTableRows } from "@/stories/ui/quota-table.stories";
import { WeeklyValueCharts } from "@/stories/ui/quota-charts.stories";
import { InteractiveSelectPills } from "@/stories/ui/select-pills.stories";
import { ApproximateAttributionStates } from "@/stories/ui/usage-section.stories";
import { RollingBreakdownStates } from "@/stories/ui/usage-tables.stories";
import { InteractiveTimezone } from "@/stories/ui/timezone-select.stories";

import {
  buildAgyMixedRange,
  buildEmptyOverview,
  buildEmptyRange,
  buildPopulatedOverview,
  buildPopulatedRange,
  buildSparseRange,
  FIXED_NOW,
  FIXTURE_MONTH,
} from "@/stories/fixtures";
import { StoryRouter } from "@/stories/story-router";

afterEach(cleanup);

it.each([
  ["google", "Google", "Google#1"],
  ["chatgpt", "ChatGPT", "ChatGPT#1"],
  ["opencode", "OpenCode Go", "Go#1"],
  ["resets", "Resets", "Reset history"],
] as const)(
  "renders the %s quota story without server credentials",
  async (quotaView, label, heading) => {
    render(<StoryRouter view="quotas" scenario="populated" quotaView={quotaView} />);

    const content =
      quotaView === "resets"
        ? screen
        : within(await screen.findByRole("region", { name: "Quota remaining history" }));
    expect(await content.findByRole("heading", { name: heading })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Quota views" });
    expect(within(nav).getByRole("link", { name: label }).getAttribute("aria-current")).toBe(
      "page",
    );
    if (quotaView === "resets") {
      const log = await screen.findByRole("region", { name: "Reset events table" });
      const table = within(log).getByRole("table");
      expect(within(table).getAllByText(/Google#1/u).length).toBeGreaterThan(0);
      expect(within(table).getByText(/ChatGPT#1/u)).toBeTruthy();
      expect(within(table).getByText(/Go#1/u)).toBeTruthy();
    }
  },
);

it("renders the empty quota story without account or window controls", async () => {
  render(<StoryRouter view="quotas" scenario="empty" />);

  expect(await screen.findByText("No quota history")).toBeTruthy();
  expect(screen.getByText("No weekly values")).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Quota accounts" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Quota window" })).toBeNull();
});

describe("Provider stories", () => {
  it("renders Codex 5h and 7d windows with multi-account and warning states", () => {
    render(<CodexStates />);

    expect(screen.getAllByText("5h").length).toBeGreaterThan(0);
    expect(screen.getAllByText("7d").length).toBeGreaterThan(0);
    expect(screen.getAllByText("ChatGPT#1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("ChatGPT#2").length).toBeGreaterThan(0);
    expect(screen.getByText(/Latest attempt failed/u)).toBeTruthy();
    expect(screen.getByText(/Clock anomaly/u)).toBeTruthy();
    expect(screen.queryByText("Limited")).toBeNull();
  });

  it("opens the AGY secondary pool disclosure when it contains an alert", () => {
    render(<AgyStates />);

    expect(screen.getAllByText("Google#1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Google#2").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Claude and GPT models").length).toBeGreaterThan(0);

    const disclosures = screen
      .getAllByText("Other models (1)")
      .map((label) => label.closest("details"));
    expect(disclosures.some((details) => details?.open)).toBe(true);
    expect(screen.queryByText(/Clock anomaly/u)).toBeNull();
  });

  it("marks only the tightest OpenCode subject and respects the 35% boundary", () => {
    render(<OpenCodeStates />);
    expect(screen.getAllByText("Tightest")).toHaveLength(1);
    expect(screen.getAllByText("Go#1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Go#2").length).toBeGreaterThan(0);

    const overview = buildPopulatedOverview("UTC", FIXTURE_MONTH);
    const projected = dashboardQuotaSubjects(
      overview.quotas.subjects,
      new Date(FIXED_NOW),
      subscriptionPlugin,
    );
    const base = projected.find((subject) => subject.source === "opencode");
    if (!base) {
      throw new Error("Missing OpenCode fixture");
    }
    const withRemaining = (account: string, remaining: number): QuotaSubject => ({
      ...base,
      account,
      latest_valid: base.latest_valid
        ? {
            ...base.latest_valid,
            windows: base.latest_valid.windows.map((window) => ({
              ...window,
              remaining_percent: remaining,
              used_percent: 100 - remaining,
              status: "ok",
            })),
          }
        : null,
    });

    cleanup();
    render(<OpenCodeOverview subjects={[withRemaining("Go#1", 35), withRemaining("Go#2", 80)]} />);
    expect(screen.getByText("Tightest")).toBeTruthy();

    cleanup();
    render(<OpenCodeOverview subjects={[withRemaining("Go#1", 36), withRemaining("Go#2", 80)]} />);
    expect(screen.queryByText("Tightest")).toBeNull();
  });

  it("renders OpenRouter source currency and cumulative delta states", () => {
    render(<OpenRouterStates />);

    expect(screen.getAllByText("OpenRouter").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/USD\s*137\.42/u).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Reported usage delta (7d)").length).toBeGreaterThan(0);
    expect(screen.getByText("Discontinuity")).toBeTruthy();
    expect(screen.getByText("Delayed")).toBeTruthy();
  });

  it("renders DeepSeek source currencies without treating net change as spend or burn", () => {
    render(<DeepSeekStates />);

    expect(screen.getAllByText(/CNY\s*83\.50/u).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/USD\s*11\.25/u).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Topped up").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Granted").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Incomplete history").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Unavailable").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Delayed").length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/spend|burn/iu);
  });

  it("pins every provider Mobile story to the 390px viewport", () => {
    for (const story of [
      CodexMobile,
      AgyMobile,
      OpenCodeMobile,
      OpenRouterMobile,
      DeepSeekMobile,
    ]) {
      expect(JSON.stringify(story.globals)).toContain('"mobile"');
    }
  });
});

describe("UI component stories", () => {
  it("renders quota card shell caller warnings and same-source account grouping", () => {
    render(<QuotaCardShellStates />);

    expect(screen.getAllByText("ChatGPT#1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("ChatGPT#2").length).toBeGreaterThan(0);
    expect(screen.getByText(/Latest attempt failed/u)).toBeTruthy();
    expect(screen.getByText(/Latest attempt was empty/u)).toBeTruthy();
    expect(screen.getByText(/Clock anomaly/u)).toBeTruthy();
    expect(screen.getByText(/future_clock_skew/u)).toBeTruthy();
  });

  it("switches shared SelectPills state and reports the selected values", () => {
    render(<InteractiveSelectPills />);

    const windows = screen.getByRole("group", { name: "Rolling usage window" });
    fireEvent.click(within(windows).getByRole("button", { name: "7d" }));
    expect(within(windows).getByRole("button", { name: "7d" }).getAttribute("aria-pressed")).toBe(
      "true",
    );

    const formats = screen.getByRole("group", { name: "Number format" });
    fireEvent.click(within(formats).getByRole("button", { name: "Exact" }));
    expect(screen.getByText("7d · exact")).toBeTruthy();
  });

  it("switches the timezone select value", () => {
    render(<InteractiveTimezone />);

    fireEvent.change(screen.getByLabelText("Timezone"), { target: { value: "UTC" } });
    expect(screen.getByText("Selected timezone: UTC")).toBeTruthy();
  });

  it("renders both a sufficient and a partial weekly-value series", () => {
    render(<WeeklyValueCharts />);

    expect(screen.getByText(/codex-main · Codex · sufficient/u)).toBeTruthy();
    expect(screen.getByText(/Claude and GPT models · partial pricing/u)).toBeTruthy();
  });

  it("uses the Kolkata 7d range for the approximate attribution banner", () => {
    render(<ApproximateAttributionStates />);

    expect(screen.getByText(/Approximate attribution · Asia\/Kolkata 7d/u)).toBeTruthy();
    expect(screen.getByText(/Approximate bucket boundaries/u)).toBeTruthy();
    expect(screen.getByText(/Asia\/Kolkata has a non-whole-hour/u)).toBeTruthy();
  });

  it("renders excluded Codex auto-review at $0 outside measured coverage", () => {
    render(<RollingBreakdownStates />);

    const heading = screen.getByText("Excluded Codex auto-review · $0 outside measured coverage");
    const section = heading.parentElement;
    if (!section) {
      throw new Error("Missing excluded section");
    }
    expect(within(section).getAllByText(/\$0/u).length).toBeGreaterThan(0);
    expect(within(section).queryByText(/subtotal/u)).toBeNull();
    expect(within(section).queryByText(/Unpriced: codex-auto-review/u)).toBeNull();
  });

  it("renders Codex and both AGY pools in the cross-provider reset table", () => {
    render(<QuotaTableRows />);

    const region = screen.getByRole("region", { name: "Reset events table" });
    const table = within(region).getByRole("table");
    expect(within(table).getAllByText(/Codex/u).length).toBeGreaterThan(0);
    expect(within(table).getAllByText(/Gemini Models/u).length).toBeGreaterThan(0);
    expect(within(table).getAllByText(/Claude and GPT models/u).length).toBeGreaterThan(0);
  });

  it("keeps real partial and missing-rate rows in the UI story fixtures", () => {
    const partial = buildSparseRange("UTC", "7d");
    expect(partial.rows.some((row) => row.is_partial && row.partial_columns.length > 0)).toBe(true);

    const missingRate = buildAgyMixedRange("UTC", "24h");
    expect(missingRate.rows.some((row) => (row.valuation?.missing.length ?? 0) > 0)).toBe(true);
  });
});

describe("Storybook fixtures", () => {
  it("returns usage rows only for the fixture month while keeping live balances and quotas", () => {
    const current = buildPopulatedOverview("UTC", FIXTURE_MONTH);
    expect(current.usage.rows.length).toBeGreaterThan(0);
    expect(current.usage.latest_bucket_start).not.toBeNull();
    expect(current.quotas.subjects.length).toBeGreaterThan(0);
    expect(current.balances.length).toBeGreaterThan(0);

    const otherMonth = buildPopulatedOverview("UTC", "2026-10");
    expect(otherMonth.usage.month).toBe("2026-10");
    expect(otherMonth.usage.rows).toEqual([]);
    expect(otherMonth.usage.latest_bucket_start).toBeNull();
    expect(otherMonth.usage.data_age_seconds).toBeNull();
    expect(otherMonth.usage.source_freshness).toEqual([]);
    expect(otherMonth.quotas.subjects).toEqual(current.quotas.subjects);
    expect(otherMonth.balances).toEqual(current.balances);
  });

  it("keeps the nine-key fixture to the three recently reporting OpenCode keys", () => {
    const subjects = buildPopulatedOverview("UTC", FIXTURE_MONTH).quotas.subjects;
    const projected = dashboardQuotaSubjects(subjects, new Date(FIXED_NOW), subscriptionPlugin);
    const visible = projected.filter((subject) => subject.source === "opencode");
    expect(subjects.filter((subject) => subject.source === "opencode")).toHaveLength(9);
    expect(visible.map((subject) => subject.account)).toEqual(["Go#1", "Go#2", "Go#3"]);
    expect(visible.find((subject) => subject.account === "Go#3")?.latest_attempt?.status).toBe(
      "error",
    );
    expect(visible.some((subject) => subject.account === "Go#4")).toBe(false);
    expect(JSON.stringify(projected)).not.toMatch(/key-fp-/u);
  });

  it("builds realistic rolling range fixtures with current-hour and cache-rate coverage", () => {
    const hourly = buildPopulatedRange("Asia/Shanghai", "24h");
    expect(hourly.granularity).toBe("hour");
    expect(hourly.series).toHaveLength(2);
    expect(hourly.range_end > hourly.current_hour_start).toBe(true);
    expect(hourly.series[0]?.points).toHaveLength(24);
    expect(hourly.series[0]?.points.at(-1)?.includes_current_hour).toBe(true);
    expect(hourly.series[0]?.totals.cache_hit_rate).toBeGreaterThan(0);
    expect(hourly.series[0]?.points[0]?.valuation?.usd).toBeGreaterThan(0);

    const mixed = buildAgyMixedRange("Asia/Shanghai", "24h");
    expect(mixed.series.some((item) => item.source === "agy" && item.unit_kind === "step")).toBe(
      true,
    );
    expect(mixed.rows.some((row) => row.model === "deepseek-v4-pro-preview")).toBe(true);

    const daily = buildPopulatedRange("UTC", "7d");
    expect(daily.granularity).toBe("day");
    expect(daily.series[0]?.points.length).toBeGreaterThan(0);
    expect(daily.series[0]?.points.at(-1)?.includes_current_hour).toBe(true);

    expect(buildEmptyRange("UTC", "30d").series).toEqual([]);
  });

  it.each([
    { timezone: "UTC", attribution: "exact", approximate: false },
    { timezone: "Asia/Kolkata", attribution: "approximate", approximate: true },
  ])(
    "derives $timezone bucket attribution for populated and empty overview and daily responses",
    ({ timezone, attribution, approximate }) => {
      const overviews = [
        buildPopulatedOverview(timezone, FIXTURE_MONTH),
        buildEmptyOverview(timezone, FIXTURE_MONTH),
      ];

      for (const response of overviews.map((overview) => overview.usage)) {
        expect(response.bucket_attribution).toBe(attribution);
        if (approximate) {
          expect(response.bucket_attribution_note).toContain("Asia/Kolkata");
        } else {
          expect(response.bucket_attribution_note).toBeNull();
        }
      }
    },
  );
});
it("leads with new PRs, groups them by repository and supports a repository filter", async () => {
  render(<StoryRouter view="activity" scenario="populated" timezone="UTC" />);
  const region = await screen.findByRole("region", { name: "New PRs" });
  const feed = within(region);
  expect(
    region.compareDocumentPosition(screen.getByText(/Needs Attention Queue/)) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(feed.getAllByRole("link")[0]?.textContent).toContain("Improve keyboard navigation");
  expect(screen.getByText(/Needs Attention Queue/).closest("details")?.open).toBe(false);
  fireEvent.click(feed.getByRole("button", { name: "Group by repo" }));
  const group = within(feed.getByRole("group", { name: "octocat/demo-app" }));
  expect(group.getAllByRole("link").map((a) => a.textContent?.trim())).toEqual([
    "Improve keyboard navigation in the command palette",
    "Remove the legacy settings panel",
  ]);
  fireEvent.change(feed.getByRole("combobox", { name: "Repository" }), {
    target: { value: "acme/worker-api" },
  });
  await screen.findByText("acme/worker-api ×");
  expect(feed.queryByText(/Improve keyboard navigation/)).toBeNull();
  fireEvent.click(feed.getByRole("button", { name: "Draft" }));
  expect(await feed.findByText(/acme\/worker-api #41 · draft/)).toBeTruthy();
});
it("opens Activity from navigation and filters latest PR states with a coverage warning", async () => {
  render(<StoryRouter view="overview" scenario="stale" timezone="UTC" />);
  fireEvent.click(await screen.findByRole("link", { name: "Activity" }));
  expect(await screen.findByText("New PRs")).toBeTruthy();
  expect(screen.getByText(/Sync incomplete/)).toBeTruthy();
  expect(screen.getByText(/acme\/worker-api #41 · draft/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Merged" }));
  await screen.findByRole("button", { name: "Merged", pressed: true });
  expect(screen.queryByText(/acme\/worker-api #41 · draft/)).toBeNull();
  expect(screen.getByText(/octocat\/demo-app #42 · merged/)).toBeTruthy();
});
it("shows priority badges and lets readers inspect drafts without treating pending checks as ready", async () => {
  render(<StoryRouter view="activity" scenario="populated" />);
  fireEvent.click(await screen.findByText(/Needs Attention Queue/));
  for (const badge of ["Conflict", "CI failed: lint", "Changes requested", "Ready to merge"]) {
    expect(screen.getByText(badge)).toBeTruthy();
  }
  fireEvent.click(screen.getByText("Pending & Drafts (2)"));
  expect(screen.getByText("Draft", { selector: "span" })).toBeTruthy();
  expect(screen.getByText("Blocked")).toBeTruthy();
  expect(screen.getByText("Checks pending")).toBeTruthy();
});
it.each(["empty", "stale"] as const)(
  "reports a clear queue only with complete coverage (%s)",
  async (scenario) => {
    render(<StoryRouter view="activity" scenario={scenario} />);
    await screen.findByText("New PRs");
    fireEvent.click(screen.getByText(/Needs Attention Queue/));
    if (scenario === "empty") {
      expect(screen.getByText("No new PRs need attention in this period.")).toBeTruthy();
    } else {
      expect(screen.queryByText("No new PRs need attention in this period.")).toBeNull();
      expect(screen.getByText(/Partial coverage/)).toBeTruthy();
    }
  },
);
it("shows repo valuation and separate token totals, sorting missing values last", async () => {
  render(<StoryRouter view="activity" scenario="repo-valuation" />);
  const table = within(await screen.findByRole("table", { name: "GitHub Repo Report" }));
  expect(table.getByText("AI Usage")).toBeTruthy();
  const demo = within(table.getByRole("row", { name: /octocat\/demo-app/ }));
  expect(demo.getByText(/Codex · 30 responses · 1.2M tok/)).toBeTruthy();
  expect(demo.getByText(/Antigravity · 45 steps · 280K tok/)).toBeTruthy();
  expect(demo.getByText("≥$12.50")).toBeTruthy();
  expect(demo.getAllByText("partial")).toHaveLength(2);
  expect(screen.getByText("≥$28.50")).toBeTruthy();
  fireEvent.click(table.getByRole("button", { name: "Sort by Est. API Value" }));
  expect(table.getAllByRole("row")[1]?.textContent).toContain("alias:scratch");
  expect(within(table.getByRole("row", { name: /alias:scratch/ })).getAllByText("—")).toHaveLength(
    7,
  );
  fireEvent.click(table.getByRole("button", { name: "alias:scratch" }));
  await screen.findByText("alias:scratch ×");
  expect(screen.getAllByText("$16.00")).toHaveLength(2);
});
it.each([MaskedRepo, MaskedRepoMobile])(
  "shows a private lock and friendly masked repository filters",
  async (story) => {
    render(<StoryRouter view="activity" scenario={story.args?.scenario ?? "empty"} />);
    const table = within(await screen.findByRole("table", { name: "GitHub Repo Report" }));
    const button = table.getByRole("button", { name: /acme\/s…p/ });
    expect(within(button).getByLabelText("Private repository")).toBeTruthy();
    expect(screen.getByRole("option", { name: "acme/s…p" })).toBeTruthy();
    fireEvent.click(button);
    await screen.findByText("acme/s…p ×");
    expect(document.body.textContent).not.toContain("masked:");
  },
);
it.each([RepoValuation, RepoValuationMobile])(
  "shows split fleet coverage and exclusions in repo valuation stories",
  async (story) => {
    render(<StoryRouter view="activity" scenario={story.args?.scenario ?? "empty"} />);
    const footer = within(await screen.findByRole("region", { name: "Coverage & Unattributed" }));
    expect(footer.getByText("Local attribution share")).toBeTruthy();
    expect(footer.getByText("Client vs gateway fleet comparison")).toBeTruthy();
    expect(footer.getByText(/85% of local Codex responses/)).toBeTruthy();
    expect(footer.getByText(/90% of local Antigravity steps/)).toBeTruthy();
    expect(footer.getByText(/114.3%/)).toBeTruthy();
    expect(footer.getByText(/Antigravity · Unavailable/)).toBeTruthy();
    for (const label of ["Local (no remote)", "Excluded repos", "Unattributed"]) {
      expect(footer.getByText(label)).toBeTruthy();
    }
    expect(footer.getByText(/Codex · 2 responses · 60K tok/)).toBeTruthy();
    expect(footer.getByText("$0.50")).toBeTruthy();
  },
);
it("sorts repos and switches or clears the feed filter without losing other rows", async () => {
  render(<StoryRouter view="activity" scenario="populated" timezone="UTC" />);
  const table = within(await screen.findByRole("table", { name: "GitHub Repo Report" }));
  expect(table.getAllByRole("row")[1]?.textContent).toContain("octocat/demo-app");
  fireEvent.click(table.getByRole("button", { name: "Sort by Open" }));
  expect(table.getAllByRole("row")[1]?.textContent).toContain("acme/worker-api");
  fireEvent.click(table.getByRole("button", { name: "acme/worker-api" }));
  await screen.findByText("acme/worker-api ×");
  expect(screen.queryByText(/Improve keyboard navigation/)).toBeNull();
  fireEvent.click(table.getByRole("button", { name: "octocat/demo-app" }));
  await screen.findByText("octocat/demo-app ×");
  expect(screen.queryByText(/Retry transient/)).toBeNull();
  fireEvent.click(table.getByRole("button", { name: "octocat/demo-app" }));
  expect(await screen.findByText(/acme\/worker-api #41 · draft/)).toBeTruthy();
});
it.each(["populated", "empty", "stale"] as const)(
  "links today's activity with the selected timezone when configured (%s)",
  async (scenario) => {
    render(<StoryRouter view="overview" scenario={scenario} timezone="UTC" />);
    await screen.findByRole("link", { name: "Activity" });
    const link = screen.queryByRole("link", { name: /Today's Activity/ });
    if (scenario === "empty") {
      expect(link).toBeNull();
      return;
    }
    expect(link?.getAttribute("href")).toBe("/activity/today?tz=UTC");
    expect(link?.textContent).toContain("Needs Attention");
    expect(link?.textContent?.includes("Sync incomplete")).toBe(scenario === "stale");
  },
);
