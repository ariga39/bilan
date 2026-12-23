# bilan — Design Specification (v1)

> Status: **accepted (v1)**.
> Principle: **Data first, zero premature complexity.** Get reliable, auditable multi-machine data flowing into D1 and visible on one clean page; do not invent missing metrics, do not display uncollected data as `0`, and do not add new upstream collection tasks.

## 1. Product Positioning & v1 Scope Matrix

`bilan` is a personal AI consumption aggregator and dashboard built on **Cloudflare Workers + D1**.

Upstream tools remain the authoritative collectors (sources of truth) for their respective domains. Each source is integrated **strictly for what it already collects reliably without manual pulling**:

| Platform | Token Usage (`usage_buckets`) | Quota Windows (`quota_observations`) | Balance (`balance_snapshots`) | Transport & Source |
| :--- | :--- | :--- | :--- | :--- |
| **Codex (ChatGPT Pro)** | **Included** (`debitmetre` `usage.jsonl`) | **Included** (`telemetre` Codex quota observations) | N/A | Push (`shippers/debitmetre.py` usage; `shippers/telemetre.py` quota) |
| **OpenCode Go** | **Included** (`orihsus` `audit.jsonl`) | **Included** (`orihsus` `usage/YYYY-MM-DD.jsonl`) | N/A | Push (`shippers/orihsus.py`) |
| **Antigravity (AGY)** | Direct push of CLI planner steps | Direct push or `telemetre` | N/A | Push (`shippers/agy.py`, `shippers/telemetre.py`) |
| **OpenRouter** | N/A | N/A | **Included** (`/api/v1/credits`) | Pull (Worker Cron) |
| **DeepSeek** | N/A | N/A | **Included** (`/user/balance`) | Pull (Worker Cron) |

### v1 Scope (Included)

1. **Read/Write Split across two Workers sharing one D1 database**:
   - **Ingest Worker (`bilan-ingest`)** owns all writes through the unified Push API (`POST /api/v1/ingest`), scheduled OpenRouter and DeepSeek balance collection, and hourly model-rate sync.
   - **Web/Read Worker (`bilan-web`)** serves the TanStack Start SSR Overview, Usage, and Quotas routes with URL search state and TanStack Query prefetch/hydration, plus the read-only query API (`GET /api/v1/*`) through a Hono server entry. Cloudflare Access protects both surfaces, with `workers_dev = false` and `preview_urls = false`. D1 is server-only.
2. **Normalized D1 storage** for 3 orthogonal telemetry kinds (`usage_buckets`, `quota_observations` + `quota_windows`, `balance_snapshots`), producer liveness (`producers`), and versioned model rates and aliases.
3. **In-repo shipper scripts** (`shippers/`) for `debitmetre` (Codex token usage), `orihsus` (OpenCode Go token usage + quota), `telemetre` (AGY & Codex quota observations), and `agy` (workstation planner steps and quota) that run independently on any host.
4. **Minimal, data-first dashboard** showing OpenRouter/DeepSeek balances, AGY / Codex / OpenCode Go quota windows + reset times, Codex and OpenCode Go usage summaries and AGY steps by account, and explicit shipper liveness vs. data freshness.

### Explicit Non-Goals (Deferred Until After Real Usage)

- Mutable-event range-revocation protocols.
- Acting as an LLM proxy or touching live inference traffic.
- Storing per-request raw logs, prompts, message bodies, tool arguments, or raw upstream credentials.
- Assuming upstream collectors share one host (they may coexist today and split across hosts tomorrow).
- Built-in user login/session management (delegated entirely to Cloudflare Access).
- Subscription cost ledger UI, alerting webhooks, or complex BI charts (deferred to v2 once v1 data is verified in daily use).

---

## 2. System Architecture (Read/Write Split)

```mermaid
flowchart LR
    subgraph Hosts["Independent Source Hosts (1..N machines)"]
        D["shippers/debitmetre.py<br/>(Codex usage.jsonl)"]
        O["shippers/orihsus.py<br/>(OpenCode audit + quota JSONL)"]
        T["shippers/telemetre.py<br/>(AGY + Codex quota observations)"]
        X["shippers/agy.py<br/>(AGY planner steps + quota)"]
    end

    subgraph CloudAPIs["External APIs"]
        OR["OpenRouter Credits API"]
        DS["DeepSeek Balance API"]
        MD["models.dev Rate Catalog"]
    end

    subgraph CF["Cloudflare Account (Shared D1)"]
        subgraph WritePlane["bilan-ingest (Write-only)"]
            Ingest["POST /api/v1/ingest<br/>(Scoped Bearer Token)"]
            Cron["Cron Trigger<br/>(Pluggable Pull Adapters)"]
        end

        D1[("Cloudflare D1<br/>(SQLite)")]

        subgraph ReadPlane["bilan-web (Read-only)"]
            Access["Cloudflare Access<br/>(Custom Domain Only)"]
            ReadAPI["GET /api/v1/* + SSR Dashboard"]
        end
    end

    D -->|HTTPS Push| Ingest
    O -->|HTTPS Push| Ingest
    T -->|HTTPS Push| Ingest
    X -->|HTTPS Push| Ingest

    Cron -->|Pull| OR
    Cron -->|Pull| DS
    Cron -->|Pull| MD

    Ingest --> D1
    Cron --> D1
    User["Browser"] --> Access --> ReadAPI --> D1
```

### Key Architectural Guarantees & Boundaries

1. **Clean Security & Auth Boundary**:
   - `bilan-web` sits exclusively behind **Cloudflare Access** on a custom domain (`workers_dev = false`, `preview_urls = false`). It has zero write endpoints and zero upstream/ingest secrets.
   - `bilan-ingest` exposes only `POST /api/v1/ingest` (authenticated via per-producer scoped Bearer tokens) and holds pull secrets (`OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`, `INGEST_PRODUCERS_JSON`). It exposes zero read/UI endpoints.
2. **Logical Dataset Identity (`producer_id`)**:
   - `producer_id` identifies a **logical dataset or shard** (e.g., `debitmetre-main`, `orihsus-main`, `telemetre-quota`, `pull-openrouter`, `pull-deepseek`), **NOT** a physical hostname.
   - When migrating a collector/gateway to another VPS, **retain the same `producer_id`** (and move/rotate its token) so historical data is never double-counted.
   - Multiple `producer_id`s for the same `source` are summed in queries **only** when they represent genuinely disjoint shards (e.g., two independent gateway instances serving non-overlapping traffic).
3. **Single-Writer Serial ACK & Out-of-Order Retry Protection**:
   - Each `producer_id` has a single active writer (enforced locally via lockfile / systemd single-instance timer), sending one batch at a time and advancing its local cursor/watermark only after receiving HTTP `200`.
   - Every push carries a **persisted monotonically increasing integer `batch_seq`** (`1, 2, 3, ...`; never wall-clock time). On timeout/transient failure, the shipper retries the **exact same payload with the same `batch_seq`**.
   - `bilan-ingest` checks `batch_seq` against `producers.last_batch_seq`: `batch_seq < last_batch_seq` returns `409 Conflict` (no writes); `batch_seq == last_batch_seq` returns `200` no-op ACK (no rewrites); `batch_seq > last_batch_seq` commits data and updates `producers.last_batch_seq` **atomically in the same D1 `batch()`**.
4. **Simple Idempotent Upsert for Append-Only Usage Sources**:
   - Because v1 `usage_buckets` come from append-only gateway logs and AGY planner transcripts, completed or active UTC hour buckets are monotonically updated via idempotent `INSERT ... ON CONFLICT DO UPDATE` (guarded by `batch_seq`). No complex mutable-event range-revocation protocol is needed in v1.
5. **Symmetric Push & Pull Data Contract**:
   - Both Push shippers and Worker Pull adapters write into the exact same normalized D1 tables.

---

## 3. Accounting, Semantics & Freshness Rules

Inherited from `debitmetre`, `orihsus`, and `telemetre`:

1. **Uncollected Metrics Stay Absent (Never `0`)**:
   - AGY quota-only installations omit token usage. The [direct-push extension](AGY_DIRECT_PUSH_DESIGN.md) supplies measured planner steps per account.
2. **Actor & Unit Semantics (No False Equivalence)**:
   - **`actor_id` is NOT always a physical machine**: `debitmetre` emits machine aliases (`actor_kind = 'machine'`), whereas `orihsus` emits `gateway_key` caller identity names (`actor_kind = 'identity'`). Queries and UI label the dimension per source rather than calling `gateway_key` a machine.
   - **Unit counts**: Codex and OpenCode Go count requests. AGY counts planner steps. Keep each unit kind in its own totals.
3. **Token Column Semantics & Completeness**:
   - Keep `NULL` (column not reported by source) strictly distinct from `0` (explicitly zero).
   - Never fabricate a cross-column "total tokens" by summing incompatible bases, and never sum token columns across different `(source, accounting_basis)` combinations.
   - **Partial-missing guard**: every bucket stores both `unit_count` and per-column measured counts (`input_counted`, `cached_counted`, `uncached_counted`, `cache_write_counted`, `output_counted`, `reasoning_counted`) plus `coverage_gaps` (units missing expected token fields). When `SUM(col_counted) < SUM(unit_count)` or `SUM(coverage_gaps) > 0`, the API and UI **must** mark that sum as **partial (incomplete)** rather than presenting it as a complete total.
   - **orihsus metadata reads**: a status-`200` record with no model, selected key, caller key, upstream attempt, outcome, or token counter is a successful gateway metadata read, not inference. It is excluded from `unit_count`/`coverage_gaps`; errors, canceled streams, and unclassified shapes stay counted. Metadata-only retained groups are re-emitted as zero-unit tombstones so older buckets are neutralized, and all usage/freshness reads ignore zero-unit rows.
   - **OpenCode Go overall coverage**: the metered fraction is `(unit_count - coverage_gaps) / unit_count` (optional counters keep their own per-column coverage). Other sources keep their per-column overall basis; no cross-source rule changes.
4. **Quota Snapshot Integrity**:
   - Shippers push **all unsent periodic observations** (including backlog accumulated during offline periods) so D1 retains sampling history.
   - **Per-subject grouping & no ghost windows**: each independently sampled subject is grouped by `(source, account)` — for `orihsus`, `account` maps to each upstream key's `key_fingerprint` so independently polled keys do not hide one another. The "current quota" view for each `(source, account)` reads windows exclusively from the **single latest `status = 'ok' AND time_anomaly IS NULL` observation** (by `sampled_at DESC, ingested_at DESC`). Windows that disappeared in the latest valid sample vanish immediately.
   - **Failures, empty samples & future-clock protection**: failed (`error`) or `empty` observations and `time_anomaly` flags from `telemetre` are stored explicitly in `quota_observations` and never converted into numeric readings (`0%` / `100%`). Latest-attempt status and data freshness exclude future-anomalous clocks (`time_anomaly IS NOT NULL` or `sampled_at` beyond allowed skew past `ingested_at`) from winning `MAX(sampled_at)`, and surface anomalous observations separately as explicit warnings so a bad future clock cannot permanently poison freshness.
5. **Shipper Liveness ≠ Data Freshness**:
   - Idle shippers may send an empty heartbeat (`usage_buckets: []`, etc.) to update `producers.last_heartbeat_at` and prove the timer/host is alive. On-demand producers use a zero expected interval and are exempt from heartbeat-age warnings.
   - **Data freshness is derived strictly from the data's own timestamps** (`MAX(quota_observations.sampled_at)`, `MAX(balance_snapshots.sampled_at)`, `MAX(usage_buckets.bucket_start)`). Uploading historical backfill or sending a heartbeat **never** makes stale quota/balance/usage data appear fresh.
6. **Balance Delta Semantics**:
   - For balance-only snapshots (e.g., DeepSeek `/user/balance`), `balance(t2) - balance(t1)` mixes top-ups and usage and must be labeled strictly as **Net Balance Change (`net_delta`)**, never as "spend" or "burn".
   - Only when a provider reports a monotonic `cumulative_usage` field (e.g., OpenRouter `total_usage`) may `cumulative_usage(t2) - cumulative_usage(t1)` be labeled **Reported Usage Delta** (flagged if a discontinuity/decrease is observed).
7. **UTC Storage & Timezone Slicing**:
   - All stored timestamps are UTC ISO-8601 (`YYYY-MM-DDTHH:MM:SSZ`).
   - Hourly UTC buckets (`YYYY-MM-DDTHH:00:00Z`) provide exact calendar day/month boundaries for whole-hour UTC offsets (e.g., `UTC`, `Asia/Shanghai` UTC+8) and hour-aligned boundaries for DST zones.

---

## 4. D1 Data Model (v1)

### 4.1 `producers` (Registry, Liveness & Replay Guard)

```sql
CREATE TABLE producers (
  producer_id               TEXT PRIMARY KEY, -- logical dataset ID: 'debitmetre-main', 'orihsus-main', 'telemetre-quota', 'pull-openrouter', 'pull-deepseek'
  mode                      TEXT NOT NULL,    -- 'push' | 'pull'
  display_name              TEXT NOT NULL,
  scopes_json               TEXT NOT NULL,    -- JSON array of {"source": "...", "kind": "..."}
  expected_interval_seconds INTEGER NOT NULL DEFAULT 3600,
  last_batch_seq            INTEGER NOT NULL DEFAULT 0, -- monotonic guard for push producers
  last_heartbeat_at         TEXT,             -- UTC ISO-8601 of last successful push/heartbeat/pull
  last_attempt_at           TEXT,             -- UTC ISO-8601 of last attempt (ok or error)
  last_status               TEXT,             -- 'ok' | 'error'
  last_error                TEXT,             -- sanitized, bounded error summary (never secrets)
  updated_at                TEXT NOT NULL
);
```

### 4.2 `usage_buckets` (Periodic Token Usage Facts)

```sql
CREATE TABLE usage_buckets (
  producer_id         TEXT NOT NULL,
  source              TEXT NOT NULL,          -- 'codex' | 'opencode' | 'agy'
  account             TEXT NOT NULL DEFAULT 'default',
  actor_kind          TEXT NOT NULL,          -- 'machine' (debitmetre/AGY) | 'identity' (orihsus gateway_key)
  actor_id            TEXT NOT NULL DEFAULT 'unknown',
  model               TEXT NOT NULL DEFAULT 'unknown',
  effort              TEXT NOT NULL DEFAULT '', -- debitmetre declared reasoning effort; '' if n/a
  bucket_start        TEXT NOT NULL,          -- UTC hour start: 'YYYY-MM-DDTHH:00:00Z'

  unit_kind           TEXT NOT NULL,          -- 'request' (Codex/OpenCode Go) | 'step' (AGY)
  unit_count          INTEGER NOT NULL DEFAULT 0,
  coverage_gaps       INTEGER NOT NULL DEFAULT 0, -- units missing expected token counts

  -- Nullable sums: NULL = column not reported by source, 0 = explicitly zero
  -- *_counted: how many units in unit_count contributed a non-null value for that column
  input_tokens        INTEGER,
  input_counted       INTEGER NOT NULL DEFAULT 0,
  cached_tokens       INTEGER,                -- cache_read_tokens / prompt_cache_hit_tokens
  cached_counted      INTEGER NOT NULL DEFAULT 0,
  uncached_tokens     INTEGER,
  uncached_counted    INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens  INTEGER,
  cache_write_counted INTEGER NOT NULL DEFAULT 0,
  output_tokens       INTEGER,
  output_counted      INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens    INTEGER,
  reasoning_counted   INTEGER NOT NULL DEFAULT 0,

  accounting_basis    TEXT NOT NULL DEFAULT 'unknown',
  source_version      TEXT NOT NULL DEFAULT 'unknown',
  batch_seq           INTEGER NOT NULL DEFAULT 0,
  updated_at          TEXT NOT NULL,

  PRIMARY KEY (producer_id, source, account, actor_kind, actor_id, model, effort, bucket_start)
);

CREATE INDEX idx_usage_buckets_time ON usage_buckets (bucket_start, source);
CREATE INDEX idx_usage_buckets_source_time ON usage_buckets (source, bucket_start);
```

### 4.3 `quota_observations` & `quota_windows` (Atomic Quota Samples)

Split into observation header + child windows so failed/empty samples, `time_anomaly`, and window disappearances are represented faithfully.

```sql
CREATE TABLE quota_observations (
  producer_id      TEXT NOT NULL,
  sample_id        TEXT NOT NULL,             -- stable source sample ID (telemetre sample_id or deterministic orihsus poll key)
  source           TEXT NOT NULL,             -- 'agy' | 'codex' | 'opencode'
  account          TEXT NOT NULL DEFAULT 'default',
  observer_machine TEXT NOT NULL DEFAULT 'unknown', -- host that performed the quota sample
  sampled_at       TEXT NOT NULL,             -- UTC ISO-8601
  interval_seconds INTEGER,                   -- configured sampling interval for staleness calculation
  status           TEXT NOT NULL,             -- 'ok' | 'empty' | 'error'
  time_anomaly     TEXT,                      -- NULL or sanitized anomaly code/list from telemetre
  error_summary    TEXT,                      -- NULL or sanitized short error when status = 'error'
  ingested_at      TEXT NOT NULL,

  PRIMARY KEY (producer_id, sample_id)
);

CREATE INDEX idx_quota_obs_latest ON quota_observations (source, account, sampled_at DESC);

CREATE TABLE quota_windows (
  producer_id          TEXT NOT NULL,
  sample_id            TEXT NOT NULL,
  bucket_id            TEXT NOT NULL,         -- telemetre bucket_id (AGY model group / Codex limit_id) or orihsus key_fingerprint
  slot                 TEXT NOT NULL,         -- telemetre slot (e.g. '5h', 'weekly', 'primary'/'secondary') or orihsus ('rolling', 'weekly', 'monthly')
  label                TEXT,                  -- optional display alias (e.g. orihsus key name, AGY/Codex bucket label)
  used_percent         REAL,                  -- 0..100, NULL if not reported
  remaining_percent    REAL,                  -- 0..100, NULL if not reported
  status               TEXT,                  -- 'ok' | 'limited' | 'cooldown' | 'unknown'
  resets_at            TEXT,                  -- UTC ISO-8601 or NULL
  window_duration_mins INTEGER,
  meta_json            TEXT,                  -- small bounded JSON for non-sensitive metadata

  PRIMARY KEY (producer_id, sample_id, bucket_id, slot),
  FOREIGN KEY (producer_id, sample_id) REFERENCES quota_observations (producer_id, sample_id) ON DELETE CASCADE
);
```

### 4.4 `balance_snapshots` (Prepaid API Platform Balances)

```sql
CREATE TABLE balance_snapshots (
  producer_id       TEXT NOT NULL,
  provider          TEXT NOT NULL,            -- 'openrouter' | 'deepseek' | ...
  account           TEXT NOT NULL DEFAULT 'default',
  currency          TEXT NOT NULL,            -- 'USD' | 'CNY' | ...
  sampled_at        TEXT NOT NULL,            -- UTC ISO-8601

  total_balance     REAL,                     -- Remaining available balance
  topped_up_balance REAL,                     -- Paid/recharged portion if reported
  granted_balance   REAL,                     -- Free/promotional portion if reported
  cumulative_usage  REAL,                     -- Monotonic cumulative spend if reported (OpenRouter total_usage)
  credit_limit      REAL,                     -- Total purchased credits / cap if reported
  is_available      INTEGER,                  -- 1/0 boolean if reported
  ingested_at       TEXT NOT NULL,

  PRIMARY KEY (producer_id, provider, account, currency, sampled_at)
);

CREATE INDEX idx_balance_latest ON balance_snapshots (provider, account, currency, sampled_at DESC);
```

### 4.5 `model_rates` & `model_rate_aliases` (Versioned API Pricing)

Migration `0005_model_rates.sql` imports the standard USD text rates from the retired 2026-12-03 browser snapshot (`api-rates.json)) and seeds the existing aliases. It records the retired `gpt-5.1-codex` rate with source `manual`. Rates are keyed by `(provider, model, effective_from, source)`. Aliases map provider-specific names to canonical model IDs.

The Web Worker uses the latest rate effective at each bucket's UTC `bucket_start`, with the earliest recorded rate as the fallback for older buckets. For the same effective timestamp, precedence is `manual`, then `models.dev`, then `seed`. A newer effective rate can apply to later buckets. Scheduled sync preserves the original rows.

---

## 5. Flexible Push & Pull Interfaces

### 5.1 Unified Push API (`POST /api/v1/ingest` on `bilan-ingest`)

Every request is authenticated by `Authorization: Bearer <token>`. The Worker resolves `producer_id` and its exact allowed `(source, kind)` tuples from `INGEST_PRODUCERS_JSON` (never trusting a `producer_id` from the request body).

#### Authorization Model (Explicit Scopes, No Cartesian Product)

Each producer config specifies explicit `(source, kind)` scope pairs:

```json
{
  "debitmetre-main": {
    "token_sha256": "...",
    "display_name": "debitmetre (Codex usage)",
    "expected_interval_seconds": 3600,
    "scopes": [
      { "source": "codex", "kind": "usage_buckets" }
    ]
  },
  "orihsus-main": {
    "token_sha256": "...",
    "display_name": "orihsus (OpenCode Go)",
    "expected_interval_seconds": 1800,
    "scopes": [
      { "source": "opencode", "kind": "usage_buckets" },
      { "source": "opencode", "kind": "quota_observations" }
    ]
  },
  "telemetre-quota": {
    "token_sha256": "...",
    "display_name": "telemetre (AGY + Codex quota)",
    "expected_interval_seconds": 1800,
    "scopes": [
      { "source": "agy", "kind": "quota_observations" },
      { "source": "codex", "kind": "quota_observations" }
    ]
  }
}
```

With explicit `(source, kind)` tuples, `telemetre-quota` can write `(codex, quota_observations)` without being authorized to write `(codex, usage_buckets)` (which belongs exclusively to `debitmetre-main`).

#### Request Envelope (`schema_version: 1`, `orihsus-main` example)

```json
{
  "schema_version": 1,
  "batch_seq": 42,
  "usage_buckets": [
    {
      "source": "opencode",
      "account": "default",
      "actor_kind": "identity",
      "actor_id": "laptop-key",
      "model": "deepseek-reasoner",
      "effort": "",
      "bucket_start": "2026-11-26T14:00:00Z",
      "unit_kind": "request",
      "unit_count": 18,
      "coverage_gaps": 0,
      "input_tokens": 120000,
      "input_counted": 18,
      "cached_tokens": 80000,
      "cached_counted": 18,
      "uncached_tokens": 40000,
      "uncached_counted": 18,
      "cache_write_tokens": null,
      "cache_write_counted": 0,
      "output_tokens": 9500,
      "output_counted": 18,
      "reasoning_tokens": 4200,
      "reasoning_counted": 18,
      "accounting_basis": "orihsus-audit-v1",
      "source_version": "0.1.0"
    }
  ],
  "quota_observations": [
    {
      "sample_id": "opencode:a1b2c3d4e5f6:2026-11-26T14:30:00Z",
      "source": "opencode",
      "account": "a1b2c3d4e5f6",
      "observer_machine": "gateway-1",
      "sampled_at": "2026-11-26T14:30:00Z",
      "interval_seconds": 300,
      "status": "ok",
      "time_anomaly": null,
      "error_summary": null,
      "windows": [
        {
          "bucket_id": "a1b2c3d4e5f6",
          "slot": "weekly",
          "label": "go-key-1",
          "used_percent": 42.5,
          "remaining_percent": 57.5,
          "status": "ok",
          "resets_at": "2026-12-01T00:00:00Z",
          "window_duration_mins": 10080
        }
      ]
    }
  ],
  "balance_snapshots": []
}
```

#### Contract & Guardrails

1. **Idempotent Usage Upsert (`usage_buckets`)**:
   - `INSERT ... ON CONFLICT(...) DO UPDATE ... WHERE excluded.batch_seq >= usage_buckets.batch_seq`.
   - Shippers re-aggregate the complete UTC hour(s) touched since the last watermark (from append-only JSONL) and push full bucket values for those hours.
2. **Heartbeat Support**:
   - An envelope with empty `usage_buckets`, `quota_observations`, and `balance_snapshots` is valid and updates only `producers.last_heartbeat_at`, `last_attempt_at`, `last_status = 'ok'`, and `last_batch_seq`.
3. **Replay & Ordering Guard (Atomic with Data)**:
   - `batch_seq` is a persisted monotonic positive integer (`1, 2, 3, ...`) maintained per producer; on failure the shipper retries the exact same batch with the same `batch_seq`.
   - `batch_seq < producers.last_batch_seq` → `409 Conflict` (stale retry, no writes).
   - `batch_seq == producers.last_batch_seq` → `200 OK` no-op ACK (no rewrites).
   - `batch_seq > producers.last_batch_seq` → data writes and `producers.last_batch_seq` update commit **atomically in the same D1 `batch()`**.
4. **Quota & Balance Idempotency**:
   - `quota_observations`: `INSERT ... ON CONFLICT(producer_id, sample_id) DO NOTHING` (observations are immutable once sampled; windows inserted for newly accepted observations).
   - `balance_snapshots`: `INSERT ... ON CONFLICT DO UPDATE` by `(producer_id, provider, account, currency, sampled_at)`.
5. **Bounded Payload & Strict Validation**:
   - Max 500 total rows (buckets + observations + windows + balances) and 512 KiB request body.
   - Rejects unknown `schema_version`, unauthorized `(source, kind)` scope (`403`), negative counts, `*_counted > unit_count`, percentages outside `[0, 100]`, non-hour-aligned `bucket_start`, or malformed UTC timestamps (`400`).

### 5.2 In-Repo Shippers (`shippers/`)

Python 3 stdlib scripts (zero external dependencies), single-instance locked (`flock` / lockfile), persisting the in-flight batch + monotonic `batch_seq` so retries resend the identical batch and advance the local cursor only after HTTP `200` ACK:

| Shipper | Local Source | Shipped Scopes | Mapping Notes |
| :--- | :--- | :--- | :--- |
| `shippers/debitmetre.py` | `usage.jsonl` | `(codex, usage_buckets)` | `actor_kind='machine'`, `unit_kind='request'`. Aggregates touched UTC hours by `(machine_id, model, effort)` with per-column `*_counted` and `coverage_gaps`; supports `--backfill`. |
| `shippers/orihsus.py` | `audit.jsonl` + `usage/YYYY-MM-DD.jsonl` | `(opencode, usage_buckets)`, `(opencode, quota_observations)` | `actor_kind='identity'` (`gateway_key`), `unit_kind='request'`. Usage and quota share the upstream `key_fingerprint` as `account` and the same anonymous Go label. Missing or invalid audit fingerprints stay under `default` with a null public account. Quota windows use `bucket_id = key_fingerprint`, `label = key_alias`, `slot = rolling/weekly/monthly`. |
| `shippers/agy.py` | CLI transcript and status-line snapshots | `(agy, usage_buckets)`, `(agy, quota_observations)` | Attributes planner steps to the observed account and ships changed quota snapshots. |
| `shippers/telemetre.py` | `telemetre` centre quota SQLite | `(agy, quota_observations)`, `(codex, quota_observations)` | Reads both `provider IN ('agy', 'codex')` quota observations only (no AGY token usage). Uses centre insertion-order cursor (`rowid` / `received_at`) or bounded idempotent rescan (never a single `sampled_after` timestamp cursor, which would drop late-arriving older `sampled_at` or same-second samples). Maps `provider` → `source`, `account` → `account`, `bucket_id` (AGY model group / Codex `limit_id`) & `slot` (e.g. `5h`/`weekly`) → `quota_windows.(bucket_id, slot)`. Ships all unsent observations including `error`/`empty`/`time_anomaly`. |

### 5.3 Pluggable Worker Pull Adapters (`scheduled` Cron on `bilan-ingest`)

```ts
export interface PullAdapter {
  readonly producerId: string;
  readonly provider: string;
  readonly providerLabel: string;
  readonly displayName: string;
  readonly expectedIntervalSeconds: number;
  pull(
    apiKey: string,
    sampledAt: string,
    fetchImpl?: typeof fetch,
  ): Promise<Array<BalanceSnapshotInput>>;
}
```

- Balance collection runs every 30 minutes (`*/30 * * * *`). Each configured balance adapter runs independently under `Promise.allSettled`. `workers/ingest/src/plugins.ts` binds `env.OPENROUTER_API_KEY` / `env.DEEPSEEK_API_KEY` to the provider package adapters; provider packages never receive the ingest `Env`.
- Pull failures update `producers.last_attempt_at`, `last_status = 'error'`, and a sanitized `last_error`. The last successful heartbeat remains available.
- **v1 Adapters**:
  1. `pull-openrouter`: `GET https://openrouter.ai/api/v1/credits` (secret `OPENROUTER_API_KEY`) → `balance_snapshots` (`USD`, `credit_limit = total_credits`, `cumulative_usage = total_usage`, `total_balance = total_credits - total_usage`).
  2. `pull-deepseek`: `GET https://api.deepseek.com/user/balance` (secret `DEEPSEEK_API_KEY`) → one `balance_snapshots` row per `balance_infos` entry (`CNY` / `USD`, `total_balance`, `topped_up_balance`, `granted_balance`, `is_available`).
  3. `pull-model-rates`: `GET https://models.dev/api.json` at the start of every UTC hour (`0 * * * *`, expected interval 3,600 seconds). Syncs OpenAI, Google, Anthropic, and OpenCode Go. It compares the feed to the latest effective `models.dev` or `seed` version. If neither exists at the scheduled time, it uses the latest effective manual rate as the baseline. New and changed rates are appended with the scheduled time as their effective timestamp. An unchanged feed still refreshes producer liveness.

#### Adding a Provider Plugin

1. Create `packages/<provider>/` with its own `package.json` and `tsconfig.json`. Export the domain plugin from `src/index.ts` (`.`), and the provider-specific card/UI descriptor from `src/ui.tsx` (`./ui`). Keep identity, labels, producer metadata, accounting/valuation policy, visibility rules, and the provider card together in that package.
2. Register the domain plugin in `workers/web/src/plugins.ts` so `QuotaSource` / `BalanceProvider`, the registries, and the closed balance API validator stay exhaustive. Register the UI descriptor in `workers/web/src/client-plugins.ts`; `SUBSCRIPTION_CLIENT_DESCRIPTORS` and `BALANCE_CLIENT_DESCRIPTORS` are exhaustive records. A subscription descriptor carries the domain plugin, Usage order/accent, quota tab label/order, and the Overview quota slot registration (`quota-hero` or `quota-wide`, order, and `Component`); a balance descriptor carries the domain plugin, order, and accent (`line`, `title`, `icon`, `Icon`). Common Usage, Quotas, and Balance views read descriptor metadata directly; only the Overview card body is provider-specific.
3. In `workers/ingest/src/plugins.ts`, add the domain plugin to `SUBSCRIPTION_PLUGINS` for subscription rate sync or `BALANCE_PLUGINS` for balance snapshots. If the provider is pull-based, add `src/ingest.ts` (`./ingest`) with a narrow `PullAdapter` that receives only `apiKey`, register it in the exhaustive `PULL_ADAPTERS` record in `workers/ingest/src/plugins.ts`, and bind the secret there. Every registered balance provider requires a pull adapter. Push-only subscription providers use scoped producer configuration and export just the domain and UI entries. Preserve timeout, redirect, sanitized-error, and `NULL` semantics.
4. Add focused behavior tests for registry/conformance invariants, provider-specific valuation or pool mapping, and pull adapter metadata/output/error behavior.

---

## 6. Tech Stack & Tooling

Architectural stack decisions are fixed here so implementation stays consistent across all slices:

- **Monorepo & Package Manager**: `pnpm` workspaces + TypeScript (`strict`).
- **Workers Runtime & Routing**: Cloudflare Workers + D1 (`wrangler`), routed with **Hono**.
- **Frontend (`bilan-web`, TanStack Start SSR on Workers)**:
  - **React + TypeScript + Vite** + **TanStack Start** (file routes and URL search)
  - **TanStack Router** for the shared Overview/Usage navigation contract and **TanStack Query** for loader-prefetched, SSR-hydrated reads
  - **Tailwind CSS** + **shadcn/ui** (Radix UI primitives) + **lucide-react** icons
  - **Recharts** for balance history and rolling usage charts
- **Cloudflare Build/Runtime**: **`@cloudflare/vite-plugin`** + `wrangler`; a custom Worker entry routes public `/api/*` through Hono while TanStack Start serves SSR. D1 remains server-only.
- **D1 queries & migrations**: **`drizzle-orm`** (`drizzle-orm/d1`) for typed queries. Apply schema changes from `migrations/*.sql` with `wrangler d1 migrations`.
- **Formatting, Linting & Testing (JS/TS)**:
  - **oxfmt** (formatter)
  - **oxlint** with Cloudflare's official preset (**`@cloudflare/oxlint-config`**)
  - **Vitest** (with `@cloudflare/vitest-pool-workers` for local Miniflare/D1 integration tests)
- **Host Shippers (`shippers/`)**: Python 3 standard library only (zero third-party runtime dependencies), tested with `unittest`.

---

## 7. Repository Layout (Proposed)

```text
bilan/
├── docs/
│   ├── DESIGN.md
│   └── TASKS.md
├── migrations/
│   └── 0001_initial.sql
├── packages/
│   ├── shared/                 # Provider-agnostic DTOs, schemas, registries, time/valuation helpers
│   ├── ui/                     # Reusable dashboard primitives and domain base components
│   ├── codex/ agy/ opencode/   # Subscription domain plugins + provider UI descriptors
│   └── openrouter/ deepseek/   # Balance domain plugins + UI + narrow ingest adapters
├── workers/
│   ├── ingest/                 # bilan-ingest (Hono POST /api/v1/ingest + Cron pullers)
│   └── web/                    # bilan-web (TanStack Start SSR + Hono GET /api/v1/*)
│       └── src/
│           ├── pages/          # Overview, Usage, Quotas page composition
│           ├── shell/          # Dashboard shell, navigation, refresh/error states
│           ├── stories/        # Storybook stories and synthetic fixtures
│           ├── styles.css      # Tailwind entry with workspace @source globs
│           ├── routes/         # TanStack file routes
│           ├── query/          # TanStack Query/server-function glue
│           └── worker/quota/   # Quota read/projection modules
└── shippers/                   # Standalone Python 3 stdlib shippers for source hosts
    ├── common.py               # Shared HTTPS push client, lockfile, batch_seq, retry
    ├── debitmetre.py
    ├── orihsus.py
    ├── telemetre.py
    ├── agy.py
    ├── agy_hook.py
    ├── agy_statusline.py
    └── agy_local.py
```

---

## 8. Minimal v1 Read APIs & Dashboard (`bilan-web`)

Keep v1 focused strictly on **seeing real, accurate data clearly** (zero manual-pull dependencies):

### Read Endpoints
- `GET /api/v1/overview?tz=Asia/Shanghai&month=2026-11`:
  - **Producer Liveness**: `producers` list (`last_heartbeat_at`, `last_status`, `last_error`, stale indicator).
  - **Balances**: latest `balance_snapshots` per `(provider, account, currency)` with `sampled_at` age, 7d/30d **Net Balance Change (`net_delta`)**, and (where available, e.g. OpenRouter) **Reported Usage Delta**.
  - **Quotas** (AGY, Codex & OpenCode Go): for each `(source, account)` (where `orihsus` uses `account = key_fingerprint`, and `telemetre` uses configured account aliases for `agy` and `codex`), windows from the **single latest `status = 'ok' AND time_anomaly IS NULL` observation** (with `resets_at` & `sampled_at` age), plus the latest non-future-anomalous attempt status/error and any `time_anomaly` warnings surfaced separately.
  - **Monthly Usage** (Codex, OpenCode Go and direct-push AGY): totals grouped by `(source, account, accounting_basis, unit_kind, actor_kind, actor_id, model, effort)` with separate token columns, `unit_count`, `coverage_gaps`, and per-column completeness flags (`is_partial`). Accounts are populated for AGY and attributed Codex and OpenCode Go usage. AGY uses steps as its unit. Sources with no usage buckets in the selected month are omitted.
- `GET /api/v1/usage/range?tz=Asia/Shanghai&window=24h` (`24h` | `7d` | `30d`):
  - A bounded UTC-hour range independent of the selected calendar month. It always includes the current partial hour; `range_start` is the first inclusive hour, `range_end` is exclusive, and `current_hour_start` names the partial hour. `24h` returns hourly points while `7d`/`30d` group the same hourly buckets into local daily points.
  - Series stay split by `(source, account, accounting_basis, unit_kind)` and retain per-column counts, `NULL` counters, and `is_partial`. `cache_hit_rate` divides summed cached tokens by summed total input (for AGY, fresh input plus cache reads) only when both counters cover the same units and the input denominator is positive; missing or incompatible coverage and zero denominators stay `null` (unavailable), never a fabricated `0%`.
- `GET /api/v1/balances/history?provider=openrouter&days=30`:
  - Balance time-series for sparklines/tables.
- `GET /api/v1/quotas`:
  - Latest quota observations and windows, also included in Overview.
- `GET /api/v1/quotas/history?source=agy&range=30d&window=7d`
  - Requires `source=codex|agy|opencode`. Selects one quota window and returns the observed series, its reset markers, and the available windows per anonymous account. The `7d`, `30d`, and `90d` ranges keep the latest observation in each UTC hour, four-hour block, and day respectively, plus the observations at reset and missing-data boundaries.
- `GET /api/v1/quotas/weekly-value?source=agy&weeks=12`
  - Requires `source=codex|agy`. Returns observed and implied weekly API values for attributed Codex accounts or AGY quota pools. Accepts 1–26 weeks and defaults to 12.
- `GET /api/v1/quotas/resets?range=7d&limit=50`
  - Defaults to weekly scheduled rollovers and weekly mid-cycle resets. Accepts optional `source`, `window` (`7d|5h|rolling|monthly`), and `midCycleOnly=true` filters; an explicit nonweekly window keeps its scoped API behavior, while the `/quotas/resets` UI is weekly-only. Returns at most 50 events by default and accepts limits from 1 to 200.

All public read responses use stable anonymous account labels.
### Minimal v1 Page Sections
Overview, Usage, and weekly quota valuation use versioned D1 rates on the server for Codex, OpenCode Go, and AGY. Estimates use standard USD text rates and exclude long-context premiums and subscription fees. Each hourly bucket contributes independently when its required counters are complete. Go cache-write premiums apply to reported writes. Bilan preserves logged `codex-auto-review` approval usage and assigns it $0 outside the pricing coverage calculation. Usage valuation reports priced units, excluded units when present, and models without a matching rate.

0. **TanStack Start routes** share navigation, loading and error states, and TanStack Query SSR hydration. Pages accept `?tz=` for the display timezone. Overview (`/`) shows the current month. Usage uses `/usage/24h`, `/usage/7d`, or `/usage/30d`. Legacy `/usage?range=7d` and `/?view=usage` bookmarks redirect to the appropriate window path. Quotas uses `/quotas/google`, `/quotas/chatgpt`, and `/quotas/opencode` with an optional `/7d`, `/30d`, or `/90d` suffix. `/quotas/resets` shows the 50 newest weekly events over the last seven days. Historical month summaries are available through the Overview API.
1. **Overview quotas first**: compact Codex, AGY and recently observed OpenCode Go summaries with the limiting reading, reset time and sample age visible; expandable details retain every window and status. OpenCode Go keys whose latest trustworthy observation is seven days old or older are omitted from the dashboard display, while a newer failed/empty attempt restores visibility.
2. **Health Strip**: Producer liveness (`last_heartbeat_at` / errors) clearly distinguished from each data source's own `sampled_at` / `bucket_start` freshness. Healthy collectors collapse to one line.
3. **Balances & history**:
   - OpenRouter & DeepSeek current balances (+ Net Balance Change; + Reported Usage Delta for OpenRouter). Empty balances collapse to one line and do not request history.
   - 30-day balance history loads after the first useful content; each currency keeps its own series and axis.
4. **Token Usage Summary (Timezone / Rolling interval switchable)**: the Overview links to the dedicated Usage view.
   - **Rolling intervals (`24h` / `7d` / `30d`)**: hour-bounded windows that include the current partial hour, with request or step counts, input/output tokens, weighted input-token cache hit rate, and hourly (`24h`) or daily (`7d`/`30d`) trends split by source, account, accounting basis and unit kind. Missing/incompatible cache counters and zero denominators show unavailable, not `0%`.
   - **Codex** (`debitmetre`, by machine/model/effort) & **OpenCode Go** (`orihsus`, by identity/model) sortable breakdown tables for the selected rolling window, with detail, machine/identity and model views per account (e.g. `OpenCode Go · Go#1`). **By API token** groups downstream identity rows across upstream accounts by gateway key name, then model, keeping sources, accounting bases and units separate. The range API returns dimensional rows alongside time series for the same window, with separate token columns and explicit coverage.
   - AGY usage appears only when direct-push step buckets exist.
5. **Quotas** shows implied weekly values for ChatGPT and Google subscription pools, quota remaining history with chart gaps at resets, and a reset log. See [Quota History & Implied Weekly Value Design](QUOTA_HISTORY_DESIGN.md) for the valuation and reset rules.

---

## 9. Privacy & Security Checklist

- `bilan-web`:
  - `workers_dev = false` and `preview_urls = false` in `wrangler.toml`.
  - Served exclusively on a custom domain protected by **Cloudflare Access (Zero Trust)**.
  - Holds **zero** write routes and **zero** upstream/ingest secrets.
- `bilan-ingest`:
  - Exposes **zero** read/UI routes.
  - Every push token is hashed (SHA-256), constant-time compared, mapped to a single logical `producer_id`, and restricted to explicit `(source, kind)` scope tuples.
- No prompts, conversation text, file paths, raw upstream API keys, or OAuth tokens are accepted or stored.
- Operational errors written to `producers.last_error` and `quota_observations.error_summary` are sanitized and bounded in length so secrets or upstream response bodies never leak into D1.
