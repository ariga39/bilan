import { BALANCE_PLUGINS } from "@bilan/shared";
import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";

import { PullError } from "../src/pull/http";
import { PULL_ADAPTERS, pullAdapters } from "../src/pull/registry";
import type { Env } from "../src/types";
import { mockUpstream } from "./mock-upstream";
import type { UpstreamMock } from "./mock-upstream";

const SAMPLED_AT = "2026-11-27T12:00:00.000Z";
const openRouterOnly: Env = {
  DB: env.DB,
  OPENROUTER_API_KEY: "test-openrouter-key",
};
const deepSeekOnly: Env = {
  DB: env.DB,
  DEEPSEEK_API_KEY: "test-deepseek-key",
};

const timeoutFetch: typeof fetch = async () => {
  const error = new Error("timed out");
  error.name = "TimeoutError";
  throw error;
};

let upstream: UpstreamMock | null = null;

afterEach(() => {
  upstream?.restore();
  upstream = null;
});

describe("balance pull adapters", () => {
  it("derives every registered adapter's producer metadata from its balance plugin", () => {
    for (const plugin of BALANCE_PLUGINS) {
      const adapter = PULL_ADAPTERS[plugin.id];
      expect(adapter.provider).toBe(plugin.id);
      expect(adapter.producerId).toBe(plugin.producerId);
      expect(adapter.providerLabel).toBe(plugin.label);
      expect(adapter.displayName).toBe(plugin.displayName);
      expect(adapter.expectedIntervalSeconds).toBe(plugin.expectedIntervalSeconds);
    }
    expect(pullAdapters.map((adapter) => adapter.provider)).toEqual(
      BALANCE_PLUGINS.map((plugin) => plugin.id),
    );
  });

  it("enables each adapter only from its own configured secret", () => {
    expect(PULL_ADAPTERS.openrouter.isEnabled(openRouterOnly)).toBe(true);
    expect(PULL_ADAPTERS.deepseek.isEnabled(deepSeekOnly)).toBe(true);
    expect(PULL_ADAPTERS.openrouter.isEnabled({ DB: env.DB })).toBe(false);
    expect(PULL_ADAPTERS.deepseek.isEnabled({ DB: env.DB })).toBe(false);
  });

  it("maps OpenRouter credits to a remaining balance without reading the DeepSeek key", async () => {
    upstream = mockUpstream(() => ({
      body: { data: { total_credits: 50, total_usage: 12.5 } },
    }));

    const snapshots = await PULL_ADAPTERS.openrouter.pull(openRouterOnly, SAMPLED_AT);

    expect(snapshots).toEqual([
      {
        provider: "openrouter",
        account: "default",
        currency: "USD",
        sampled_at: SAMPLED_AT,
        total_balance: 37.5,
        topped_up_balance: null,
        granted_balance: null,
        cumulative_usage: 12.5,
        credit_limit: 50,
        is_available: null,
      },
    ]);
    expect(upstream.calls).toEqual([
      {
        url: "https://openrouter.ai/api/v1/credits",
        method: "GET",
        authorization: "Bearer test-openrouter-key",
        redirect: "manual",
      },
    ]);
  });

  it("maps DeepSeek currencies and preserves missing optional values as null", async () => {
    upstream = mockUpstream(() => ({
      body: {
        balance_infos: [{ currency: "cny", total_balance: "83.50" }],
      },
    }));

    const snapshots = await PULL_ADAPTERS.deepseek.pull(deepSeekOnly, SAMPLED_AT);

    expect(snapshots).toEqual([
      {
        provider: "deepseek",
        account: "default",
        currency: "CNY",
        sampled_at: SAMPLED_AT,
        total_balance: 83.5,
        topped_up_balance: null,
        granted_balance: null,
        cumulative_usage: null,
        credit_limit: null,
        is_available: null,
      },
    ]);
    expect(upstream.calls).toEqual([
      {
        url: "https://api.deepseek.com/user/balance",
        method: "GET",
        authorization: "Bearer test-deepseek-key",
        redirect: "manual",
      },
    ]);
  });

  it("preserves timeouts and provider-specific error messages", async () => {
    await expect(
      PULL_ADAPTERS.openrouter.pull(openRouterOnly, SAMPLED_AT, timeoutFetch),
    ).rejects.toMatchObject({
      name: "PullError",
      message: "OpenRouter request timed out",
    });
    await expect(
      PULL_ADAPTERS.deepseek.pull(deepSeekOnly, SAMPLED_AT, timeoutFetch),
    ).rejects.toMatchObject({
      name: "PullError",
      message: "DeepSeek request timed out",
    });
    expect(new PullError("fixture").name).toBe("PullError");
  });
});
