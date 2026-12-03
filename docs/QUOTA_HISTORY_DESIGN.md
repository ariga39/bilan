# Quota History & Implied Weekly Value Design

This document specifies the agreed v1 design for quota remaining history, reset history logging, weekly subscription quota USD-equivalent estimation (`Implied weekly value`), weekly value history, D1-backed versioned model pricing, and the dedicated `/quotas` dashboard route.

## 1. Goals & Scope

Personal-use dashboard design (tolerates minor telemetry omissions while preserving accounting integrity):

1. **Quota remaining history & reset log**: Visualize remaining quota percentages over `7d`, `30d`, and `90d` without bridging across resets, and provide a reverse-chronological reset history log covering scheduled rollovers and mid-cycle resets/refills.
2. **Weekly quota USD-equivalent estimation & history**: Combine weekly quota consumption (`Δ used%`) with estimated API value (`usage_buckets` priced via versioned D1 rates) to compute the implied 100% weekly API value for that cycle's actual model mix across ChatGPT Subs (`codex`) and Google AI Subs (`agy`).
3. **D1-backed versioned pricing**: Replace the client-bundled static `workers/web/src/client/lib/api-rates.json` with a versioned D1 rate table seeded from the current price table and synced daily by `bilan-ingest`.
4. **Dedicated `/quotas` route**: Add a third top-level navigation tab (`Overview` · `Usage` · `Quotas`).
5. **Per-account Codex attribution**: Track `bilan`-side ingestion, backfill replacement of legacy `default` buckets, total reconciliation, and quota account alias alignment as a dedicated slice.

Explicitly deferred from v1:
- `simultaneous_across_accounts` cross-account reset correlation badges.
- `schedule_shift` event type in reset history.
- Expandable per-segment sub-rows inside the weekly cycle table.
- Multi-account combined Codex valuation (unattributed usage is excluded rather than merged).

## 2. Replacing `api-rates.json` (D1-Backed Versioned Pricing)

The existing `workers/web/src/client/lib/api-rates.json` bundles a 475-line static JSON into the browser, is cross-imported by `workers/web/src/worker/queries.ts`, requires manual redeploys for new models, lacks historical rate versioning, and hardcodes aliases in client code.

### Target Architecture (Two-Worker Isolation Preserved)

1. **D1 schema (`migrations/0005_model_rates.sql`)**:
   - `model_rates`: versioned by `effective_from` so each usage bucket is valued with the rate active at `bucket_start` (falling back to the earliest recorded rate for historical backfills before the first sync):
     ```sql
     CREATE TABLE model_rates (
       provider             TEXT NOT NULL, -- openai | google | anthropic | opencode-go
       model                TEXT NOT NULL, -- normalized lowercase model id
       effective_from       TEXT NOT NULL, -- UTC ISO timestamp
       source               TEXT NOT NULL, -- seed | models.dev | manual
       input_per_mtok       REAL NOT NULL,
       output_per_mtok      REAL NOT NULL,
       cache_read_per_mtok  REAL,
       cache_write_per_mtok REAL,
       updated_at           TEXT NOT NULL,
       PRIMARY KEY (provider, model, effective_from, source)
     );

     CREATE TABLE model_rate_aliases (
       provider        TEXT NOT NULL,
       alias           TEXT NOT NULL,
       canonical_model TEXT NOT NULL,
       PRIMARY KEY (provider, alias)
     );
     ```
   - **Initial seed**: Seed `model_rates` and `model_rate_aliases` from the current `api-rates.json` and known aliases so existing usage is priced immediately upon migration before the first cron sync.
   - `manual` rows (e.g., retired models such as `gpt-5.1-codex`) take precedence over `models.dev` / `seed` rows at the same or earlier `effective_from` and are never overwritten by sync.
2. **Scheduled sync in `bilan-ingest`**:
   - `bilan-web` remains strictly read-only with zero outbound fetches.
   - `bilan-ingest` runs a daily sync adapter (`pull-model-rates`, `expected_interval_seconds = 86400`) inside `scheduled.ts` that fetches `https://models.dev/api.json`, filters `openai`, `google`, `anthropic`, and `opencode-go`, and inserts into `model_rates` only when a model is new or its rates changed.
   - Liveness and errors are recorded in `producers` (`pull-model-rates`) and surfaced in `HealthSummary`.
3. **Server-side valuation only**:
   - Delete `workers/web/src/client/lib/api-rates.json`.
   - Move pure valuation math (`bucketValue`, `resolveRate`) into `packages/shared/src/valuation.ts` (zero bundled rate JSON).
   - `bilan-web` Worker (`queries.ts`) loads `model_rates` + `model_rate_aliases` from D1 and computes `valuation` (`usd`, `priced`, `missing`) server-side for Overview usage, `/usage` ranges & breakdowns, and `/quotas` weekly value cycles.
   - The browser client only formats and displays server-computed `valuation`; Storybook uses a compact synthetic fixture rate map.

## 3. Existing Data Capabilities & Attribution Rules

No changes are required to `quota_observations`, `quota_windows`, or `usage_buckets`.

1. **Google AI Subs (`agy`)**:
   - `shippers/agy.py` records `input_tokens`, `cached_tokens`, and `output_tokens` with `usage_buckets.account` matching `quota_observations.account`.
   - `model_rates` synced from `models.dev` provides `google` (Gemini) and `anthropic` (Claude) rates.
   - AGY weekly quota pools use `bucket_id` values `"Gemini Models"` (`slot = "gemini-weekly"`) and `"Claude and GPT models"` (`slot = "3p-weekly"`). Usage buckets are mapped to their corresponding pool by model family before valuation and never summed across pools.
2. **ChatGPT Subs (`codex`)**:
   - Upstream `debitmetre` already supports `account_hash` and is being deployed/backfilled in production.
   - `bilan` does **not** perform multi-account combined valuation and never mixes unattributed usage (`account = "default"` or `"unattributed"`) into per-account subscription valuation.
   - Once `shippers/debitmetre.py` emits per-account `account_hash` and legacy `default` buckets are replaced and reconciled (Slice 4), each ChatGPT account's weekly value is computed strictly from its own attributed usage buckets aligned to its `telemetre` quota account alias.

## 4. Privacy & Public Projection Boundary

Public HTTP and dashboard SSR reads use the same account projection and label numbering. Storybook applies that numbering to synthetic fixtures.
- Accounts are exposed only as anonymous per-source labels (`Google#1`, `ChatGPT#1`, `Go#1`, …).
- Raw account hashes and key fingerprints never reach browser payloads or UI strings.

## 5. API & Algorithm Design

### 5.1 Shared Window & Usage Helpers (`packages/shared`)

- **Weekly window identification**: Prefer `window_duration_mins === 10080`; fall back to known weekly `slot` identifiers (`weekly`, `7d`, `gemini-weekly`, `3p-weekly`) when `window_duration_mins` is `null`.
- **Effective used/remaining percentage**:
  - `effectiveRemaining(w)`: `w.remaining_percent` if non-null, else `100 - w.used_percent` if `w.used_percent` is non-null, else `null`.
  - `effectiveUsed(w)`: `w.used_percent` if non-null, else `100 - w.remaining_percent` if `w.remaining_percent` is non-null, else `null`.
  - When **both** `used_percent` and `remaining_percent` are `null`, preserve missing (`null`); never coerce to `0`.

### 5.2 Quota History & Reset Log (`GET /api/v1/quotas/history`)

- **Query parameters** include required `source=codex|agy|opencode`, `range=7d|30d|90d` (default `30d`), and `window=7d|5h|rolling|monthly` (default `7d`).
- **Filtering**:
  - Only `status = 'ok'` observations.
  - Exclude anomalous clocks (`time_anomaly IS NOT NULL` or `sampled_at > ingested_at + 5 min`), matching `workers/web/src/worker/quota.ts`.
  - Ignore epoch reset sentinels (`resets_at <= 1970-01-01T00:00:00Z`) when evaluating reset timestamps.
  - OpenCode Go history uses Overview's seven-day active-key rule and keeps the same labels.
- **Grouping**: Return `series` keyed by `(source, account, bucket_id, slot)` plus a top-level `resets` array (sorted by `detected_at DESC`, derived in the same pass with zero extra D1 tables):
  - Series point fields: `sampled_at`, `remaining_percent`, `used_percent`, `resets_at`, `status`, `reset_before`.
- `available_windows` lists distinct window kinds per anonymous account independently of the selected series.
- **Downsampling** keeps the latest observed point within each UTC hour (7d), four-hour block (30d), or day (90d) in each uninterrupted run. It also keeps the first and last points of each run and the exact observations around resets and missing percentages.
- **Reset & mid-cycle drop detection** (between consecutive valid samples `prev -> curr` with non-null `effectiveUsed`):
  1. `scheduled_reset`: Recorded **only** when `prev.sampled_at < prev.resets_at <= curr.sampled_at` (with valid non-epoch `prev.resets_at`). This triggers once per passed rollover even if `curr` already climbed above `prev`'s `used%`.
  2. `mid_cycle_reset`: Recorded when not a `scheduled_reset` and `effectiveUsed` drops by at least 5 percentage points (`currUsed <= prevUsed - 5`). Objectively classified by post-reset level:
     - `full`: `currUsed <= 5%`
     - `partial`: `currUsed > 5%`
     - Never infer or label whether a mid-cycle drop was an upstream global reset or a manual redemption.
  3. **Schedule-only drift**: If `resets_at` changes without satisfying `scheduled_reset` and without a `≥ 5%` used drop, **keep the segment and weekly cycle continuous** and emit no reset event.
- **Reset event payload (`resets[]`)**:
  - `source`, `account` (anonymized `ChatGPT#1` / `Google#1` / `Go#1`), `bucket_id`, `slot`
  - `kind`: `"scheduled_reset" | "mid_cycle_reset"`
  - `reset_scope`: `"full" | "partial" | null` (set for `mid_cycle_reset`)
  - `window_start` (`prev.sampled_at`), `detected_at` (`curr.sampled_at`)
  - `before_remaining_percent`, `after_remaining_percent`
  - `before_resets_at`, `after_resets_at`
- **Chart discontinuity**: Insert a `null` gap before every `scheduled_reset` / `mid_cycle_reset` so lines never bridge across resets, and render distinct vertical markers for scheduled vs. mid-cycle resets.
- **Reset log** at `GET /api/v1/quotas/resets` defaults to the last 7 days of weekly rollovers and mid-cycle resets across windows. It accepts optional `source`, `window`, and `midCycleOnly=true` filters and returns the newest events first, with a default limit of 50 and a maximum of 200.

### 5.3 Implied Weekly Value & Cycle History (`GET /api/v1/quotas/weekly-value`)

- **Query parameters** include required `source=codex|agy` and `weeks=12` (default `12`, max `26`).
- **Eligible series**: Weekly windows (`window_duration_mins === 10080` or weekly `slot` fallback) for `codex` and `agy` (per `bucket_id` pool), excluding unattributed usage buckets (`default` / `unattributed`).
- **Monotonic consumption segmenting (reset-safe foundation)**:
  - Split ordered valid observations (skipping missing-percentage points where both `used_percent` and `remaining_percent` are `null`) into monotonic consumption segments `S_1, S_2, ...`:
    - Start a new segment on `scheduled_reset` or `mid_cycle_reset`.
    - Keep the segment continuous on schedule-only `resets_at` drift.
    - Never back-project `resets_at - 7d` as a segment start.
  - **Reset-gap hour exclusion & half-open bucket alignment**:
    - Any hourly `usage_buckets` bucket `[h, h + 1h)` that intersects a reset gap `(prev.sampled_at, curr.sampled_at)` is **skipped whole** so pre-reset and post-reset usage never bleed into the same bucket.
    - Within each clean segment `[t_start, t_end)`, select matching attributed hourly usage buckets whose `bucket_start` falls inside the half-open interval `[t_start, t_end)` and does not intersect any reset gap.
    - When two or more valid samples in one hour show positive consumption, include that hour once per cycle if it intersects neither adjacent reset gap.
    - Compute segment net consumption `Δu_i = max(0, u_end - u_start)` and observed API value `V_i` using D1 `model_rates` active at each bucket's `bucket_start`.
- **Cycle aggregation**:
  - A new weekly cycle starts only on a `scheduled_reset` (schedule-only `resets_at` drift keeps the current cycle continuous; `mid_cycle_reset` starts a new segment within the same weekly cycle).
  - Flag the latest open cycle (`latest_resets_at > now`) as `in_progress: true`.
  - Aggregate clean segments inside cycle `C`:
    ```
    Δu_cycle = Σ Δu_i
    V_obs    = Σ V_i
    V_100%   = V_obs / (Δu_cycle / 100)
    ```
  - Record `segment_count` and `mid_cycle_resets` on each cycle.
- **Accounting integrity guardrails**:
  - **Minimum consumption threshold**: Applied to the cycle's total net consumption across valid segments (`Δu_cycle`). If `Δu_cycle < 10%`, return `status = "insufficient_sample"` and `implied_weekly_usd = null` (plot as empty gap, never `$0`).
  - **Pricing coverage threshold**:
    - `priced_ratio` divides priced units by total units within compatible unit kinds. If kinds differ, use the lowest coverage among them.
    - `priced_ratio < 0.8`: `status = "incomplete_pricing"`, `implied_weekly_usd = null`.
    - `0.8 <= priced_ratio < 1.0`: `status = "partial"`, display `≥$X (partial)` alongside unpriced model names.
    - `priced_ratio === 1.0`: `status = "ok"`, display whole-dollar `$X`.
  - **Model-mix context**: Return up to three `top_models` by estimated USD share. When observed USD is unavailable, use unit-count share within compatible units.

## 6. `/quotas` Page Layout

**Interim PR1.** `/quotas` is titled **Google quotas** and uses `source=agy` for charts, valuation, and reset history. The reset log independently requests the newest 50 Google events for the selected range. It includes weekly rollovers and mid-cycle events across windows, even when 5h chart data has not loaded. **Mid-cycle only** filters before the limit.

**Planned routing.** `/quotas` opens `/quotas/google`. Google, ChatGPT, and OpenCode Go each have their own quota history view. `/quotas/resets` provides the cross-platform reset log, defaulting to the newest 50 events in seven days.

The planned quota views share the Starlight Grimoire theme and `/usage` controls.

1. **Unified top toolbar**:
   - Left: `Quotas` title + source/account filter pills (`All`, `ChatGPT#1`, `Google#1`, `Go#1`, …).
   - Right: `7d / 30d / 90d` range selector + timezone selector.
2. **Section 1 — Implied weekly value**:
   - One card per eligible subscription pool (e.g. `ChatGPT#1`, `Google#1 · Gemini Models`, `Google#1 · Claude and GPT models`):
     - Header right: current-cycle implied value gold pill (omitted or `NA` when below threshold / incomplete).
     - Main chart: weekly cycle bar + trend line over the last 8–12 cycles (current `in_progress` cycle styled with translucent/dashed bar; insufficient cycles left empty).
     - Collapsible `Weekly cycles (N)` table: cycle dates, `Δ used%`, `Mid-cycle reset` badge (when `mid_cycle_resets > 0`), observed API value, implied weekly value, top models, and status/coverage tag.
3. **Section 2 — Quota remaining history**:
   - One card per account showing weekly (`7d`) remaining percentage by default, with an in-card `7d / 5h` toggle.
   - Discontinuous line across resets with subtle vertical reset markers and timestamp/reset tooltips.
4. **Section 3 — Reset history**:
   - Controlled by the top `7d / 30d / 90d` range and account filter, plus an in-card `All / Mid-cycle only` pill filter.
   - Reverse-chronological table: detected time (tooltip shows `window_start – detected_at`), account & pool (`Google#1 · Gemini Models · 7d`), event badge (`Scheduled`, `Mid-cycle reset`, `Mid-cycle refill`), remaining transition (`15% → 100%`), and `resets_at` transition.

## 7. Phased Implementation Plan & Acceptance Criteria

| Slice | Scope | Acceptance criteria |
| --- | --- | --- |
| **Slice 1: D1 versioned pricing & `models.dev` sync** | Add `migrations/0005_model_rates.sql` (`model_rates`, `model_rate_aliases`) seeded from current `api-rates.json`; add daily `pull-model-rates` sync in `bilan-ingest`; move pure valuation to `packages/shared/src/valuation.ts`; compute valuation server-side in `bilan-web` (including AGY `google`/`anthropic` rates and pool mapping); delete `workers/web/src/client/lib/api-rates.json`. | Zero pricing JSON in browser bundle; `bilan-ingest` sync is idempotent and preserves `manual` overrides; historical buckets use rates active at `bucket_start`; `/usage` and Overview show server-computed API value for Codex, OpenCode Go, and AGY. |
| **Slice 2: Quota history, reset log & weekly value Worker APIs** | Implement `GET /api/v1/quotas/history` and `GET /api/v1/quotas/weekly-value` with `10080`-min weekly detection, `effectiveUsed` with null preservation, `scheduled_reset` (`prev.sampled_at < prev.resets_at <= curr.sampled_at`), `mid_cycle_reset` (`≥ 5%` drop), continuous schedule-only drift, reset-gap whole-hour exclusion + half-open `[t_start, t_end)` alignment, cycle-level `10%` net-consumption threshold, pricing coverage guardrails, unattributed-bucket exclusion, and anonymous account projection. | Miniflare/D1 Worker tests pass for: scheduled rollover, mid-cycle full reset, mid-cycle partial refill, schedule-only drift continuity, dual-null missing sample preservation, reset-gap hour exclusion, multi-segment cycle `≥ 10%` threshold, `< 80%` / partial pricing guardrails, and unattributed bucket exclusion. |
| **Slice 3: `/quotas` UI route & Storybook** | Add `/quotas` route and top navigation tab; implement Implied Weekly Value charts/tables, Quota Remaining History charts with reset markers, and Reset History table (`All / Mid-cycle only`); add `Dashboard/Quotas` Storybook stories (default, mid-cycle reset, insufficient sample, multi-account, mobile, empty). | `/quotas` renders cleanly with anonymous labels only (`Google#N`, `ChatGPT#N`, `Go#N`), no forced explanatory prose, no zero-filled missing cycles, and full UI tests, `oxfmt`, `oxlint`, `typecheck`, `build`, and `build-storybook` pass. |
| **Slice 4: Codex per-account attribution & backfill migration** | Update `shippers/debitmetre.py` to emit `account_hash` into `usage_buckets.account`; replace legacy `default` buckets over the backfilled range; reconcile usage totals before/after replacement; align `debitmetre` account hashes with `telemetre` quota account aliases. | No double-counting between legacy `default` and backfilled `account_hash` buckets in `/usage`; reconciled totals match; multi-account ChatGPT Subs usage and `/quotas` weekly value attribute cleanly per `ChatGPT#N` while excluding any remaining unattributed rows. |
