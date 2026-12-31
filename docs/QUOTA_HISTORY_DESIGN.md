# Quota History & Implied Weekly Value Design

This document specifies the agreed v1 design for quota remaining history, reset history logging, weekly subscription quota USD-equivalent estimation (`Implied weekly value`), weekly value history, D1-backed versioned model pricing, and the dedicated `/quotas` dashboard route.

## 1. Goals & Scope

Personal-use dashboard design (tolerates minor telemetry omissions while preserving accounting integrity):

1. **Quota remaining history & reset log**: Visualize remaining quota percentages over `7d`, `30d`, and `90d` without bridging across resets, and provide a reverse-chronological reset history log covering scheduled rollovers and mid-cycle resets/refills.
2. **Weekly quota USD-equivalent estimation & history**: Combine weekly quota consumption (`Δ used%`) with estimated API value (`usage_buckets` priced via versioned D1 rates) to compute the implied 100% weekly API value for that cycle's actual model mix across ChatGPT Subs (`codex`) and Google AI Subs (`agy`).
3. **D1-backed versioned pricing**: Replace the former client-bundled static `api-rates.json` with a versioned D1 rate table seeded from the current price table and synced hourly by `bilan-ingest`.
4. **Dedicated `/quotas` route**: Add a third top-level navigation tab (`Overview` · `Usage` · `Quotas`).
5. **Per-account Codex attribution**: Track `bilan`-side ingestion, backfill replacement of legacy `default` buckets, total reconciliation, and quota account alias alignment as a dedicated slice.

Explicitly deferred from v1:
- `simultaneous_across_accounts` cross-account reset correlation badges.
- `schedule_shift` event type in reset history.
- Expandable per-segment sub-rows inside the weekly cycle table.
- Multi-account combined Codex valuation (unattributed usage is excluded rather than merged).

### AGY and ChatGPT (Codex) weekly reset interpretation (working hypothesis)

Keep the original observations and both reset deadlines so that a suspected refill can be reclassified later. A return to full quota before the scheduled rollover may start a new week if the provider moves `resets_at` to a new weekly deadline. Check subsequent readings, especially the first one showing consumption, because the correction may arrive after the refill. An unchanged deadline alone leaves the event unconfirmed.

Validate each provider separately against its own observations and any official reset announcements for the affected models and dates. For ChatGPT, track partial refills separately from returns to full quota. A missing deadline gives no evidence about whether the schedule changed.

Until the hypothesis is verified, keep the detection rules in §5.2 and the existing reset log, chart boundaries, and weekly valuation behavior.

## 2. Replacing `api-rates.json` (D1-Backed Versioned Pricing)

The former client-bundled `api-rates.json` bundled a 475-line static JSON into the browser, was cross-imported by the former worker query modules, required manual redeploys for new models, lacks historical rate versioning, and hardcodes aliases in client code.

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
   - `bilan-ingest` runs an hourly sync adapter (`pull-model-rates`, `expected_interval_seconds = 3600`) inside `scheduled.ts` that fetches `https://models.dev/api.json`, filters `openai`, `google`, `anthropic`, and `opencode-go`, and inserts into `model_rates` only when a model is new or its rates changed.
   - Liveness and errors are recorded in `producers` (`pull-model-rates`) and surfaced in `HealthSummary`.
3. **Server-side valuation only**:
   - Delete the former client-bundled `api-rates.json`.
   - Move pure valuation math (`bucketValue`, `resolveRate`) into `packages/shared/src/valuation.ts` (zero bundled rate JSON).
   - `bilan-web` loads `model_rates` and `model_rate_aliases` from D1 to value Overview usage, `/usage` ranges and breakdowns, and `/quotas` valuation intervals. Usage returns `usd`, `priced`, `missing`, and `excluded` when the estimate excludes logged units.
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
   - Bilan values `codex-auto-review` approval operations at $0 and preserves logged requests and token counters, including missing counters. Excluded operations contribute neither priced nor eligible units and never appear in missing models or model shares. OpenAI staff clarified that Auto Review is free and does not count against usage limits when signed in with ChatGPT. [OpenAI Developer Community staff reply](https://community.openai.com/t/auto-review-usage-is-absurd/1395145/8)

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
  - Exclude anomalous clocks (`time_anomaly IS NOT NULL` or `sampled_at > ingested_at + 5 min`), matching `workers/web/src/worker/quota/index.ts`.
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
     - `partial`: `currUsed > 5%`, except for AGY weekly windows. AGY weekly windows accept only scheduled resets and full mid-cycle resets. A partial increase, even a sustained one, produces no reset marker, history gap, or valuation interval boundary.
     - Never infer or label whether a mid-cycle drop was an upstream global reset or a manual redemption.
  3. **Schedule-only drift**: If `resets_at` changes without satisfying `scheduled_reset` and without a `≥ 5%` used drop, keep the valuation interval continuous and emit no reset event.
- **Reset event payload (`resets[]`)**:
  - `source`, `account` (anonymized `ChatGPT#1` / `Google#1` / `Go#1`), `bucket_id`, `slot`
  - `kind`: `"scheduled_reset" | "mid_cycle_reset"`
  - `reset_scope`: `"full" | "partial" | null` (set for `mid_cycle_reset`)
  - `window_start` (`prev.sampled_at`), `detected_at` (`curr.sampled_at`)
  - `before_remaining_percent`, `after_remaining_percent`
  - `before_resets_at`, `after_resets_at`
  - In the reset log, full AGY and ChatGPT weekly mid-cycle events also include `first_consumption`. This records `sampled_at` and the nullable `resets_at` of the first subsequent observed increase in usage before another reset. It is null until such a reading is available. The report compares that deadline to the pre-refill deadline and keeps the original pair visible. This evidence does not change interval boundaries.
- **AGY weekly snapshot replays**: While the previous deadline is still in the future, discard a reading that points back to an already expired week. Under the same non-null deadline, ignore an increase of at least 5 points that returns to or below the preceding balance within ten minutes, including repeated identical highs. Intermediate readings less than five points above the baseline can wait for the same confirmation without extending the ten-minute deadline. For near-full readings (at least 95% remaining), this requires an exact match to an earlier reading under the same uninterrupted deadline in the query range, without crossing a scheduled reset. After a same-deadline full refill, also ignore a drop of at least 5 points to the exact pre-refill balance if the exact pre-drop balance returns within ten minutes under that uninterrupted deadline. Retain sustained changes as observations.
- **AGY weekly deadline rollback**: After a gain of at least 5 points changes the deadline, a low snapshot can briefly repeat the superseded deadline. Ignore the low (including identical repeats) only if that deadline is earlier, the current deadline returns within ten minutes, and both surrounding balances are at least 5 points above the low. The returning balance cannot exceed the pre-dip balance. Keep readings across scheduled boundaries and unresolved changes. This correction applies on read and preserves stored observations.
- **Chart discontinuity**: Insert a `null` gap before every `scheduled_reset` / `mid_cycle_reset` so lines never bridge across resets, and render distinct vertical markers for scheduled vs. mid-cycle resets in weekly (`7d`) history. Nonweekly histories keep the factual remaining curve, missing-data gaps, and samples, but omit reset markers, the reset legend, and reset tooltip details.
- **Reset log** at `GET /api/v1/quotas/resets` defaults to the last 7 days of weekly scheduled rollovers and weekly mid-cycle resets. Its `All` and `Mid-cycle only` filters apply before the limit. An explicit `window` (`5h`, `rolling`, or `monthly`) keeps its scoped API behavior, separate from the weekly-only public reset log UI. The log reads only the samples needed for its events and stays independent of chart active-account visibility. It returns the newest events first, with a default limit of 50 and a maximum of 200.

### 5.3 Implied Weekly Value & Valuation Intervals (`GET /api/v1/quotas/weekly-value`)

- **Query parameters** include required `source=codex|agy` and the observation lookback `weeks` (default `12`, max `26`). Return every observed interval in the lookback.
- **Eligible series**: Weekly windows (`window_duration_mins === 10080` or weekly `slot` fallback) for `codex` and `agy` (per `bucket_id` pool), excluding unattributed usage buckets (`default` / `unattributed`).
- **Interval boundaries**: Skip observations with both percentages missing. Every scheduled rollover, mid-cycle full reset, and mid-cycle partial refill ends the preceding interval at the last valid observation and starts the next at the first valid observation after the reset. Schedule-only drift keeps the interval continuous. AGY weekly snapshot replays are removed before splitting, so a promptly reverted stale high does not create an extra interval. Interval starts use observed timestamps.
- **Reset-gap hour exclusion and half-open alignment**:
  - Skip the whole hourly bucket `[h, h + 1h)` if it overlaps a reset gap between the two observations that bracket a reset.
  - Use matching attributed buckets starting in `[started_at, ended_at)`. When at least two valid samples in one hour show positive consumption, include that hour once if it intersects neither adjacent reset gap. An hour contributes to at most one interval.
  - **Codex exhaustion basis**: Define:
    - `S = started_at`: the first valid quota observation in the cycle; the exclusive start for replayed request completions.
    - `L`: the last valid quota observation below 100% before the first full observation. `L` is not a separate response field.
    - `A = projection_basis_started_at`: the start of the measured basis. `A = S` for replay, fallback, and ordinary cycles; a trusted UTC hour boundary for interior/aligned spans.
    - `B = projection_basis_ended_at`: the end of the measured basis. `B = L` for replay/fallback, a trusted UTC hour boundary for interior/aligned spans, and `ended_at` for ordinary cycles. It is **not always `L`**.
    - The cycle still reports `used_percent = u_end - u_start`, even when `S` is nonzero. Usage after exhaustion is extra credit.
    - Replayed totals cover **request completions in `(S, L]`** exactly. Hourly sources cover **complete UTC-hour buckets in `[A, B)`**. The fallback keeps only the hourly prefix ending by `L`.
    - The denominator follows the actual projection source: replay and fallback use `u_L - u_S`; interior/aligned use `u_B - u_A`; ordinary cycles use `u_end - u_start`. A fallback is a lower estimate because its numerator is the hourly prefix ending by `L` while its denominator is `u_L - u_S`.
    - Prefer compact per-model hourly totals from the historical gateway-audit replay for exactly `(S, L]` (table `usage_interval_totals`). Rows are grouped per model, unit, accounting basis, pricing hour, and `priceable_flag`; the web prices each row at its `bucket_start`. The replay rows must cover every producer that contributed overlapping `usage_buckets`; otherwise the totals are not used.
    - If no exact totals exist, prefer a trustworthy aligned interior span from ordinary hourly data. Adjacent valid readings with the same reported percentage that bracket a UTC hour boundary establish that boundary's percentage when the readings are monotone over the interval. Choose boundaries `A < B` with `u_B - u_A >= 10%`, sum the complete hourly buckets in `[A, B)`, and expose the real `projection_basis_started_at`, `projection_basis_ended_at`, and `projection_basis_percent` (`projection_source = "hourly_interior"`, or `"hourly_aligned"` when A is the cycle start and B is L).
    - Use only hourly buckets ending by `L` as a labelled fallback (`projection_source = "hourly_fallback"`, `status = "partial"`, `≥` lower estimate) when no qualifying matched segment exists.
    - No `L`, a basis below 10%, or no measurable usage returns `insufficient_sample` / `incomplete_pricing` (`projection_source = "unavailable"`).
    - The next reset starts a fresh interval.
    - Rerun the offline replay after historical usage corrections or late-arriving audit records; the emitted SQL replaces the affected interval rows.
- **Value each interval independently**: Compute `V_obs` from request completions in `(S, L]` (replay), complete hourly buckets in `[A, B)` (interior/aligned), or the hourly prefix ending by `L` (fallback). Price each row at its `bucket_start`. Use `implied_weekly_usd = V_obs / ((u_B - u_A) / 100)` for exhausted cycles and `V_obs / (used_percent / 100)` for ordinary cycles. The result is an estimate of full quota, never exact spend. `projection_complete` is true only when `A = S`, `B = ended_at`, and the measured basis is the full observed cycle.
  - The API returns intervals in `cycles`. Each interval's `started_by_reset` carries the event's `kind` and `reset_scope`, or `null` when the first observation has no preceding reset in the lookback.
  - Flag the last interval as `in_progress: true` when `latest_resets_at > now`.
- **Accounting integrity guardrails**:
  - **Minimum consumption threshold**: If the interval's projection basis (`u_B - u_A`, which equals the observed cycle delta for ordinary intervals) is below 10%, return `status = "insufficient_sample"` and `implied_weekly_usd = null`. Any observed API value remains visible.
  - **Pricing coverage threshold**:
    - `priced_ratio` divides priced units by total units within compatible unit kinds. If kinds differ, use the lowest coverage among them.
    - Missing coverage or `priced_ratio < 0.8`: `status = "incomplete_pricing"`, `implied_weekly_usd = null`. An interval with only excluded auto-review usage has $0 observed value and missing pricing coverage.
    - `0.8 <= priced_ratio < 1.0`: `status = "partial"`, display `≥$X (partial)` alongside unpriced model names.
    - A labelled `hourly_fallback` transition: `status = "partial"` even when pricing is complete; display `≥$X (partial)`.
    - `priced_ratio === 1.0` with a matched basis: `status = "ok"`; display the numeric estimate with its basis percent and projection source.
  - **Projection basis**: Return `projection_basis_started_at`, `projection_basis_ended_at`, `projection_basis_percent`, `projection_source`, and `projection_complete`; `priced_ratio` remains the pricing signal, separate from projection coverage.
  - **Model-mix context**: Return up to three `top_models` by estimated USD share. When observed USD is unavailable, use unit-count share within compatible units.

### 5.4 Replay Interval Totals (`usage_interval_totals`)

Offline gateway-audit replay imports compact row groups keyed by `(producer_id, source, account, model, unit_kind, accounting_basis, interval_start, interval_end, bucket_start, priceable_flag)`. `interval_start` is exclusive and `interval_end` is the matched L (inclusive). `bucket_start` is the UTC pricing hour; `priceable_flag` mirrors `weekly-usage.ts` so mixed token coverage stays per-row. No raw requests are stored. The web sums only rows whose producer set covers every producer with overlapping `usage_buckets` for the same account and interval.

## 6. `/quotas` Page Layout

The platform views live under `/quotas/google`, `/quotas/chatgpt`, and `/quotas/opencode`. The default range is 30 days and the range selector changes the path. `/quotas/resets` serves the separate seven-day reset log. The timezone is shared through `?tz=`.

Quota history, weekly value and the reset log load on demand. Their five-minute
cache avoids repeatedly querying historical data as you move between views.
An open quota page does not poll. Use the header Refresh button to update it.

1. **Unified top toolbar**:
   - The quota sub-navigation selects the platform or the reset log. Within a platform, account filters select `All` or an anonymous account.
   - Right: `7d / 30d / 90d` range selector + timezone selector.
2. **Section 1 — Implied weekly value**:
   - One card per eligible subscription pool (e.g. `ChatGPT#1`, `Google#1 · Gemini Models`, `Google#1 · Claude and GPT models`):
     - Header right: current interval's implied weekly value, with `NA` when the estimate is unavailable.
     - Each interval has one stacked bar. The solid segment shows the observed API value, and the dashed segment extends it to the implied weekly value. An interval with no projection shows only its observed value. An interval with no observed value shows a gap.
     - Collapsible `Valuation intervals (N)` table: observed start and end times, `Δ used%`, a reset or refill badge for intervals that start at a mid-cycle event, observed API value, implied weekly value, top models, and pricing coverage.
3. **Section 2 — Quota remaining history**:
   - One card per account, with a window selector for the platform. Weekly history is the default. The `5h` data loads when that window is selected.
   - Weekly history is a discontinuous line with subtle vertical reset markers, a reset legend, and timestamp/reset tooltips. Nonweekly histories retain the remaining curve and gaps but hide reset markers, the legend, and reset tooltip details.
4. **Section 3 — Reset history**:
   - The dedicated view defaults to the newest 50 events from the last seven days. Its `All / Mid-cycle only` filter applies before the limit.
   - Reverse-chronological table: detected time (tooltip shows `window_start – detected_at`), account & pool (`Google#1 · Gemini Models · 7d`), event badge (`Scheduled`, `Mid-cycle reset`, `Mid-cycle refill`), remaining transition (`15% → 100%`), and `resets_at` transition.

## 7. Phased Implementation Plan & Acceptance Criteria

| Slice | Scope | Acceptance criteria |
| --- | --- | --- |
| **Slice 1: D1 versioned pricing & `models.dev` sync** | Add `migrations/0005_model_rates.sql` (`model_rates`, `model_rate_aliases`) seeded from current `api-rates.json`; add hourly `pull-model-rates` sync in `bilan-ingest`; move pure valuation to `packages/shared/src/valuation.ts`; compute valuation server-side in `bilan-web` (including AGY `google`/`anthropic` rates and pool mapping); delete the former client-bundled `api-rates.json`. | Zero pricing JSON in browser bundle; `bilan-ingest` sync is idempotent and preserves `manual` overrides; historical buckets use rates active at `bucket_start`; `/usage` and Overview show server-computed API value for Codex, OpenCode Go, and AGY. |
| **Slice 2: Quota history, reset log & weekly value Worker APIs** | Implement quota history and weekly estimates for reset-bounded intervals, with reset-gap hour exclusion, anonymous accounts, and attributed usage. | Worker tests cover scheduled rollover, full resets, partial refills, continuous schedule drift, missing samples, whole-hour gap exclusion, interval-level `10%` consumption and `80%` pricing thresholds, and unattributed bucket exclusion. |
| **Slice 3: `/quotas` UI route & Storybook** | Add `/quotas` route and top navigation tab; implement Implied Weekly Value charts/tables, Quota Remaining History charts with reset markers, and Reset History table (`All / Mid-cycle only`); add `Dashboard/Quotas` Storybook stories (default, mid-cycle reset, insufficient sample, multi-account, mobile, empty). | `/quotas` renders cleanly with anonymous labels only (`Google#N`, `ChatGPT#N`, `Go#N`), no forced explanatory prose, no zero-filled missing cycles, and full UI tests, `oxfmt`, `oxlint`, `typecheck`, `build`, and `build-storybook` pass. |
| **Slice 4: Codex per-account attribution & backfill migration** | Update `shippers/debitmetre.py` to emit `account_hash` into `usage_buckets.account`; replace legacy `default` buckets over the backfilled range; reconcile usage totals before/after replacement; align `debitmetre` account hashes with `telemetre` quota account aliases. | No double-counting between legacy `default` and backfilled `account_hash` buckets in `/usage`; reconciled totals match; multi-account ChatGPT Subs usage and `/quotas` weekly value attribute cleanly per `ChatGPT#N` while excluding any remaining unattributed rows. |
