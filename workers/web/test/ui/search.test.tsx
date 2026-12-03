import { expect, it } from "vitest";

import {
  displayTimezone,
  legacyUsageWindow,
  usageHref,
  validateTimezoneSearch,
} from "../../src/search";

it("keeps timezone as the sole dashboard search parameter", () => {
  const search = validateTimezoneSearch({
    tz: "Asia/Kolkata",
    month: "2026-10",
    range: "7d",
    view: "usage",
  });
  expect(search).toEqual({ tz: "Asia/Kolkata" });
  expect(usageHref(search, "7d")).toBe("/usage/7d?tz=Asia%2FKolkata");
});

it("uses the default timezone for a missing or invalid query value", () => {
  expect(validateTimezoneSearch({ tz: "Not/AZone" })).toEqual({});
  expect(displayTimezone({})).toBe("Asia/Shanghai");
});

it("only accepts a known usage interval from legacy URLs", () => {
  expect(legacyUsageWindow(new URLSearchParams("range=7d"))).toBe("7d");
  expect(legacyUsageWindow(new URLSearchParams("range=90d"))).toBe("24h");
  expect(usageHref({})).toBe("/usage/24h");
});
