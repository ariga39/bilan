# AGY Direct Push (Multi-Machine Token Usage & Quota) — Design Specification

> Status: **AGY workstation extension**.
> Target repo: `bilan` (reuses `bilan-ingest`, shared D1 database, `bilan-web`, and `shippers/common.py`).
> Motivation: Support multi-machine Antigravity CLI (`agy`) token usage and quota collection **with single-directory multi-account switching**, without requiring a central SSH host (`telemetre` centre) or OS-level scheduled jobs on every workstation.

---

## 1. Problem Statement & Design Goals

Previously, AGY integration in `bilan` (B4) was quota-only via `telemetre`'s central SQLite database, and AGY token usage was deferred because:
1. External scanning of `transcript.jsonl` cannot determine **which Google account** was active when the user switches accounts within the same `~/.gemini/antigravity-cli/` directory.
2. Requiring dedicated Linux users + `sudoers` + SSH delivery on every workstation (especially Windows laptops) is heavy to operate.

### Empirical Verification (`agy` v1.5.22)

Live testing against an unmodified `agy` v1.5.22 CLI via `--settings` confirmed that the official `statusLine` `stdin` JSON payload already provides **account identity, live quota buckets, session identity, and current-step token usage** inside the official runtime:

```json
{
  "cwd": "C:\\Users\\user\\project",
  "session_id": "00000000-0000-4000-8000-000000000001",
  "conversation_id": "00000000-0000-4000-8000-000000000001",
  "transcript_path": "C:\\Users\\user\\.gemini\\antigravity\\brain\\00000000-...\\.system_generated\\logs\\transcript.jsonl",
  "model": {
    "id": "Gemini 4 Neon (Medium)",
    "display_name": "Gemini 4 Neon (Medium)",
    "effort": "medium"
  },
  "version": "1.5.22",
  "context_window": {
    "total_input_tokens": 15572,
    "total_output_tokens": 19,
    "context_window_size": 1048576,
    "used_percentage": 1.485,
    "remaining_percentage": 98.515,
    "current_usage": {
      "input_tokens": 10876,
      "output_tokens": 19,
      "cache_creation_input_tokens": 0,
      "cache_read_input_tokens": 0
    }
  },
  "quota": {
    "gemini-5h":     { "remaining_fraction": 0.86834,   "reset_time": "2026-12-03T01:27:50Z", "reset_in_seconds": 16944 },
    "gemini-weekly": { "remaining_fraction": 0.7161926, "reset_time": "2026-12-08T06:44:58Z", "reset_in_seconds": 467972 },
    "3p-5h":         { "remaining_fraction": 1,         "reset_time": "1970-01-01T00:00:00Z", "reset_in_seconds": 0 },
    "3p-weekly":     { "remaining_fraction": 1,         "reset_time": "1970-01-01T00:00:00Z", "reset_in_seconds": 0 }
  },
  "agent_state": "idle",
  "plan_tier": "Google AI Pro",
  "email": "user@example.com"
}
```

And each model turn in `transcript.jsonl` writes a `PLANNER_RESPONSE` line with exact step-level token counts:

```json
{
  "step_index": 1,
  "source": "MODEL",
  "type": "PLANNER_RESPONSE",
  "status": "DONE",
  "created_at": "2026-12-02T20:45:22Z",
  "model": "gemini-4-neon-medium",
  "input_tokens": 10876,
  "cache_read_tokens": 0,
  "output_tokens": 19
}
```

### Compliance & Safety Boundaries (Antigravity Terms Section 6)

This design strictly stays within officially supported, unmodified `agy` interfaces:
- Uses only `statusLine` (`settings.json`), `SessionStart` / `Stop` hooks (`hooks.json`), and local `transcript.jsonl` files.
- Reads only AGY callback payloads and transcript records. Retains and transmits allowlisted usage and quota fields. OAuth tokens, cookies, keychain entries and prompt text are outside the collection contract.
- **Never** probes undocumented local Language Server RPCs or DevTools/CDP ports.
- **Never** spawns periodic background `agy -p /usage` polls by default (zero extra backend load).
- Raw `email` from `statusLine` is mapped locally to a user-defined `account` alias (or hashed/unattributed fallback) before leaving the host.

---

## 2. System Architecture

Each workstation acts as an independent `bilan` push producer (`producer_id`, e.g., `agy-win-laptop`, `agy-linux-dev`) pushing directly to the existing **`bilan-ingest`** Worker over HTTPS. No new Cloudflare Worker is required: `bilan-ingest` already isolates each host via per-producer scoped Bearer tokens (`INGEST_PRODUCERS_JSON`), zero read routes, and monotonic `batch_seq`.

```mermaid
flowchart LR
    subgraph Host["Workstation (1..N machines, Windows / macOS / Linux)"]
        AGY["agy CLI (unmodified)"]
        SL["shippers/agy_statusline.py<br/>(sync, <30ms, no network)"]
        HK["shippers/agy_hook.py<br/>(SessionStart + Stop, sync, <30ms)"]
        SH["shippers/agy.py<br/>(detached background process)"]

        MAP[("account_timeline.json<br/>(conv_id -> account)")]
        QS[("quota_spool.jsonl<br/>(deduped quota snapshots)")]
        TR[("~/.gemini/antigravity-cli/brain/<br/>*/.system_generated/logs/transcript.jsonl")]
        ST[(".bilan-agy-state.json<br/>(cursors, batch_seq, pending envelope)")]

        AGY -->|statusLine stdin| SL
        SL --> MAP
        SL --> QS

        AGY -->|SessionStart / Stop stdin| HK
        HK -.->|detached spawn if due| SH

        TR -->|read-only| SH
        MAP -->|read-only| SH
        QS -->|read-only| SH
        SH <--> ST
    end

    SH -->|HTTPS POST /api/v1/ingest<br/>Scoped Bearer Token| Ingest["bilan-ingest (existing Worker)"]
    Ingest --> D1[("Cloudflare D1")]
    D1 --> Web["bilan-web (existing Dashboard)"]
```

### Why Three Small Host Entry Points (All Python 3 Stdlib Only)

1. **`shippers/agy_statusline.py`** — Invoked by `agy` `statusLine.command` (throttled to max once per 300ms, hard 5s timeout, auto-disabled after 30 consecutive failures).
   - **Must never do network I/O.**
   - Captures `email -> account` attribution for each `conversation_id` and records changed `quota` snapshots locally.
2. **`shippers/agy_hook.py`** — Invoked by `agy` `SessionStart` and `Stop` hooks (synchronous, blocks agent loop).
   - **Must never do network I/O.**
   - Immediately checks lock + cooldown; if due, spawns `shippers/agy.py` as a detached background process and prints `{}` to `stdout`.
3. **`shippers/agy.py`** — Standalone replay-safe shipper reusing `shippers/common.py`.
   - Can be spawned by `agy_hook.py` **or** run manually / from an optional OS timer / with `--backfill`.
   - Reads local `transcript.jsonl` + `account_timeline.json` + `quota_spool.jsonl`, aggregates UTC hourly `usage_buckets`, and pushes to `bilan-ingest`.

---

## 3. Verified `agy` Quirks & Required Mitigations

Implementers **must** handle these four behaviors observed during live `agy` v1.5.22 testing:

1. **Staged startup population in `statusLine`**:
   - Initial `authenticating` ticks omit `email`, `plan_tier`, and `quota`.
   - `email` appears on `idle` before `plan_tier` and `quota` arrive on a subsequent tick.
   - Before the first user message, `conversation_id` is `""` and `current_usage` is `null`.
   - **Rule**: Ignore ticks with empty `email` for attribution/quota. Only write `account_timeline.json` when both `email` and `conversation_id` are non-empty. Only write `quota_spool.jsonl` when both `email` and non-empty `quota` are present.
2. **Path bug in `statusLine.transcript_path`**:
   - On `agy` v1.5.22 CLI, `statusLine` emits `...\.gemini\antigravity\brain\<id>\...` (missing `-cli`), while the actual file on disk is under `...\.gemini\antigravity-cli\brain\<id>\...`.
   - **Rule**: `shippers/agy.py` must scan the configured `--brain-dir` (default `~/.gemini/antigravity-cli/brain`) directly and **never** rely solely on `statusLine.transcript_path`.
3. **Why token accounting reads `transcript.jsonl` instead of `statusLine.context_window`**:
   - `statusLine` is throttled (300ms), so multi-tool turns with multiple `PLANNER_RESPONSE` steps can skip intermediate steps in `current_usage`.
   - `context_window.total_input_tokens` (observed `15572`) does not equal `PLANNER_RESPONSE.input_tokens` (observed `10876`), whereas `current_usage.input_tokens` (`10876`) matches `transcript.jsonl` exactly.
   - **Rule**: `transcript.jsonl` is the authoritative source for `usage_buckets`; `statusLine` is the authoritative source for `conversation_id -> account` mapping and passive `quota_observations`.
4. **Quota cache lag & whole-snapshot deduplication in `statusLine`**:
   - Immediately after a turn finishes, `statusLine.quota` may still carry the previous cached fraction until the CLI refreshes in the background.
   - Because `bilan-web` renders quota cards strictly from the **single latest valid observation** per `(source, account)`, omitting unchanged windows would make them disappear from the card.
   - **Rule**: Deduplicate by the **entire** normalized quota snapshot per account. If **any** window changes (`remaining_fraction`, `reset_time`, or the set of buckets), emit the full observation containing **all** current windows for that account. If the entire snapshot is identical to the last emitted snapshot for that account, skip emitting (no periodic duplicate re-emission).

---

## 4. Local Configuration & State Files

Default state directory: `~/.local/state/bilan-agy/` (Linux/macOS) or `%LOCALAPPDATA%\bilan-agy\` (Windows), overridable via `--state-dir` or `BILAN_AGY_STATE_DIR`.

### 4.1 Local Host Config (`config.json`)

```json
{
  "producer_id": "agy-win-laptop",
  "machine": "win-laptop",
  "endpoint": "https://ingest.example.com/api/v1/ingest",
  "token_file": "~/.config/bilan-agy/token",
  "brain_dirs": [
    "~/.gemini/antigravity-cli/brain"
  ],
  "email_map": {
    "alice@example.com": "pro-a",
    "bob@example.com": "pro-b"
  },
  "unmapped_account_policy": "hash",
  "min_push_interval_seconds": 60,
  "statusline_output": ""
}
```

- **`email_map`**: Maps lowercase `email` to a stable `account` alias (consistent with `telemetre` and `bilan`). Raw emails are never stored in D1.
- **`unmapped_account_policy`**:
  - `"hash"` (default): `"acct-" + sha256(email.lower())[:12]` so unexpected accounts remain distinct without leaking raw email addresses.
  - `"unattributed"`: `"unattributed"`.
- **`token_file`** (or `BILAN_AGY_TOKEN` env var): Keeps the Bearer token out of `settings.json` / `hooks.json` / process argv.

### 4.2 `agy` Client Wiring

1. `~/.gemini/antigravity-cli/settings.json`:
   ```json
   {
     "statusLine": {
       "type": "command",
       "command": "python3 -S /path/to/bilan/shippers/agy_statusline.py --config ~/.config/bilan-agy/config.json",
       "enabled": true,
       "stack_with_default": true
     }
   }
   ```
   *(On Windows, use the explicit Python executable path if `python3` resolves to the Microsoft Store stub.)*

2. `~/.gemini/config/hooks.json`:
   ```json
   {
     "bilan-agy-shipper": {
       "SessionStart": [
         {
           "type": "command",
           "command": "python3 -S /path/to/bilan/shippers/agy_hook.py --config ~/.config/bilan-agy/config.json",
           "timeout": 5
         }
       ],
       "Stop": [
         {
           "type": "command",
           "command": "python3 -S /path/to/bilan/shippers/agy_hook.py --config ~/.config/bilan-agy/config.json",
           "timeout": 5
         }
       ]
     }
   }
   ```

### 4.3 Local State Files

1. **`account_timeline.json`** (atomically written via temp file + `os.replace`, guarded by a short lock; **written only when the observed account changes**, never on every `statusLine` tick):
   ```json
   {
     "version": 1,
     "conversations": {
       "00000000-0000-4000-8000-000000000001": {
         "agy_version": "1.5.22",
         "events": [
           { "observed_at": "2026-12-02T20:45:21Z", "account": "pro-a", "plan_tier": "Google AI Pro" }
         ]
       }
     }
   }
   ```
   - **Attribution rule**: For each `PLANNER_RESPONSE` step, pick the latest `observed_at <= step.created_at` entry for that `conversation_id` (or fall back to the latest global timeline entry if a per-conversation entry is absent). If no account was observed at or before `step.created_at`, attribute the step to `"unattributed"`.
   - **No retroactive re-attribution**: Once a step has been reported, its account attribution is never retroactively rewritten.
   - **Write minimization & concurrency**: Recording per-`conversation_id` timelines only when the account changes avoids disk writes on routine `statusLine` refreshes while preventing cross-attribution if two `agy` windows run concurrently under different accounts. *(Note: in `agy -i "<prompt>"` mode, the very first step's `created_at` can occasionally precede the first `statusLine` `email` tick by ~1–2s and will fall back to `"unattributed"` under strict `observed_at <= created_at`.)*

2. **`quota_spool.jsonl`** (append-only JSONL, rotated/compacted only after HTTP `200` ACK advances the cursor):
   Each line is one normalized observation ready for `shippers/agy.py`:
   ```json
   {
     "sample_id": "agy-sl-pro-a-20261202T204525Z-a1b2c3d4",
     "account": "pro-a",
     "plan_tier": "Google AI Pro",
     "agy_version": "1.5.22",
     "sampled_at": "2026-12-02T20:45:25Z",
     "quota": {
       "gemini-5h": { "remaining_fraction": 0.86834, "reset_time": "2026-12-03T01:27:50Z", "reset_in_seconds": 16944 }
     }
   }
   ```

3. **`.bilan-agy-state.json`**:
   - Follows the exact durability contract of `shippers/debitmetre.py` / `orihsus.py` / `telemetre.py`:
     - `batch_seq` (monotonic int)
     - `pending_envelope` (exact JSON payload persisted **before** HTTP POST; retried verbatim on failure/timeout/non-200)
     - `last_push_attempt_at` / `last_push_ok_at` (used by `agy_hook.py` cooldown)
     - `quota_spool_cursor` (inode/generation + byte offset)
     - `transcript_files` map: `path -> { size, mtime_ns, byte_offset, seen_steps_digest }` + touched UTC hour rebuilds.

---

## 5. Data Mapping onto `bilan`'s Unified Push Contract (`POST /api/v1/ingest`)

### 5.1 Producer Scope Configuration (`INGEST_PRODUCERS_JSON`)

One producer entry per machine (disjoint shard):

```json
{
  "agy-win-laptop": {
    "token_sha256": "<sha256-hex>",
    "display_name": "AGY (win-laptop)",
    "expected_interval_seconds": 0,
    "scopes": [
      { "source": "agy", "kind": "usage_buckets" },
      { "source": "agy", "kind": "quota_observations" }
    ]
  }
}
```

> **`expected_interval_seconds: 0` (On-Demand / Event-Driven Producer)**:
> Because `agy_hook.py` only runs while `agy` is actively used, a closed laptop will not emit idle heartbeats. Setting `expected_interval_seconds: 0` (or an explicit `liveness_mode: "on_demand"` field) instructs `bilan-web` to display `last_heartbeat_at` / `last_status` without raising false "stale/offline" alarms when the workstation is idle.

### 5.2 `usage_buckets` Mapping (`source = "agy"`)

Only `transcript.jsonl` lines with `"type": "PLANNER_RESPONSE"` are counted as model steps (user messages, tool results, and `GENERIC` steps are ignored).

| `usage_buckets` column | Value for AGY |
| :--- | :--- |
| `source` | `"agy"` |
| `account` | Mapped account alias from `account_timeline.json` (fallback `"unattributed"`) |
| `actor_kind` | `"machine"` |
| `actor_id` | Configured `machine` alias (e.g., `"win-laptop"`) |
| `model` | Raw `PLANNER_RESPONSE.model` (e.g., `"gemini-4-neon-medium"`, fallback `"unknown"`) |
| `effort` | `""` (effort is already embedded in `model` string; do not fabricate) |
| `bucket_start` | UTC hour floor of `PLANNER_RESPONSE.created_at` (`YYYY-MM-DDTHH:00:00Z`) |
| `unit_kind` | `"step"` |
| `unit_count` | Count of `PLANNER_RESPONSE` records in that bucket |
| `coverage_gaps` | Steps missing any of `input_tokens`, `cache_read_tokens`, or `output_tokens` |
| `input_tokens` / `input_counted` | Sum of non-null `input_tokens` / count of steps with non-null `input_tokens` |
| `cached_tokens` / `cached_counted` | Sum of non-null `cache_read_tokens` / count of steps with non-null `cache_read_tokens` |
| `output_tokens` / `output_counted` | Sum of non-null `output_tokens` / count of steps with non-null `output_tokens` |
| `uncached_tokens` / `cache_write_tokens` / `reasoning_tokens` | `null` (`*_counted = 0`) — never fabricated as `0` |
| `accounting_basis` | `"agy-transcript-v1"` |
| `source_version` | `agy_version` from `account_timeline.json` (fallback `"unknown"`) |

**Deduplication & Hour Rebuild**:
- Within a host, deduplicate steps by `(conversation_id, step_index)`.
- Whenever any transcript file adds steps belonging to UTC hour `H`, recompute the complete bucket(s) for hour `H` across all local transcripts touching hour `H` and emit the replacement bucket (matching `bilan`'s idempotent full-bucket upsert semantics).
- **Important multi-machine constraint**: Do not file-sync `~/.gemini/antigravity-cli/brain/` across machines that have different `producer_id`s, or those synced transcripts will be counted by both producers.

### 5.3 `quota_observations` & `quota_windows` Mapping (`source = "agy"`)

| Column | Value |
| :--- | :--- |
| `sample_id` | Deterministic ID from `quota_spool.jsonl` (stable across retries) |
| `source` | `"agy"` |
| `account` | Mapped account alias |
| `observer_machine` | Configured `machine` alias |
| `sampled_at` | UTC ISO-8601 timestamp from `quota_spool.jsonl` |
| `interval_seconds` | `null` (event-driven passive observation) |
| `status` | `"ok"` when `quota` has >= 1 bucket; `"empty"` if empty |
| `time_anomaly` | `null` (server-side future-clock protection in `bilan-web` still applies) |
| `error_summary` | `null` |

Window key normalization from `statusLine.quota`:

| `statusLine.quota` key | `bucket_id` | `slot` | `window_duration_mins` |
| :--- | :--- | :--- | :--- |
| `gemini-5h` | `"Gemini Models"` | `"gemini-5h"` | `300` |
| `gemini-weekly` | `"Gemini Models"` | `"gemini-weekly"` | `10080` |
| `3p-5h` | `"Claude and GPT models"` | `"3p-5h"` | `300` |
| `3p-weekly` | `"Claude and GPT models"` | `"3p-weekly"` | `10080` |
| Any other `<key>` | `<key>` | `<key>` | `null` |

- `remaining_percent`: `round(remaining_fraction * 100, 4)` (preserve `null` if missing; floor displayed value at `0` on read; flag out-of-range in `meta_json`).
- `used_percent`: `null` (never fabricate if upstream reports remaining fraction; or keep consistent with `shippers/telemetre.py` — check `shippers/telemetre.py` exact convention during implementation!).
- `resets_at`: `reset_time` if valid RFC3339 and `> 1970-01-01T00:00:00Z`, else `null` (epoch zero means window not yet triggered).
- `meta_json`: bounded JSON with `{"origin": "agy-statusline", "plan_tier": ..., "agy_version": ...}`.

---

## 6. Changes Required in `bilan`

### 6.1 `packages/shared/` & `workers/ingest/`
1. **Allow `(agy, usage_buckets)`**:
   - Permit `source: "agy"` in `usage_buckets` validation (`unit_kind: "step"` is already supported by `bilan-ingest` and requires no change).
2. **On-demand producer liveness**:
   - Allow `expected_interval_seconds: 0` (or explicit `liveness_mode: "on_demand"`) in `INGEST_PRODUCERS_JSON` validation without breaking existing positive-interval producers.
3. **No D1 schema migration required** (verify existing `CHECK` constraints in `migrations/` — `usage_buckets` already defines `unit_kind TEXT NOT NULL` and `account TEXT NOT NULL`).

### 6.2 `workers/web/`
1. **Remove the "AGY is quota-only" omission** when AGY `usage_buckets` rows exist:
   - Render AGY usage in its own section/table grouped by `(account, machine, model)` with `unit_kind = "step"` and `accounting_basis = "agy-transcript-v1"`.
   - Preserve the existing invariant: **never sum AGY (`step`) with Codex (`request`) or OpenCode Go (`request`)**, and if no AGY usage rows exist in D1, continue omitting AGY from usage rather than rendering `0`.
   - Show `account` clearly for AGY rows (since multi-account switching is the primary use case).
2. **Producer health card**:
   - When `expected_interval_seconds === 0` (on-demand), render status as `on-demand` / `idle` rather than `stale` when `last_heartbeat_at` is older than a fixed interval, while still surfacing `last_status === 'error'`.
3. **Quota cards**:
   - Reuse existing `quota_observations` + `quota_windows` selection (`MAX(sampled_at)` per `(source, account)` across all producers). Multiple machines pushing the same `(agy, account)` naturally converge on the latest valid reading.
   - Ensure `bucket_id` / `slot` naming matches `shippers/telemetre.py` if migrating from `telemetre-quota` to direct push so history stays continuous.

### 6.3 `shippers/`
Add three stdlib-only Python 3.9+ scripts + unit tests:
- `shippers/agy_statusline.py`
- `shippers/agy_hook.py`
- `shippers/agy.py`
- `shippers/tests/test_agy_shipper.py`

---

## 7. Hook Detach & Cooldown Mechanics (`agy_hook.py`)

1. Read `stdin` JSON (with a tight timeout/EOF read; ignore malformed stdin gracefully so `agy` is never blocked).
2. Always print `{}` to `stdout` and flush before exiting (exit code `0` even on internal errors; log errors to a local file `agy-hook.log`, never to `stdout`).
3. Check `last_push_attempt_at` in `.bilan-agy-state.json`:
   - If `hookEventName == "Stop"` and `now - last_push_attempt_at < min_push_interval_seconds` (default `60s`), exit immediately. Any trailing steps from a short session within the cooldown window remain safely in local state/transcripts and are flushed on the next `SessionStart`.
   - If `hookEventName == "SessionStart"`, always spawn if `pending_envelope` is non-empty or unsent quota/transcript changes exist.
4. Try non-blocking lock probe (or let `shippers/agy.py` exit quietly on `LockHeldError`).
5. Spawn `shippers/agy.py --config <path> --no-heartbeat`:
   - **Windows**: `subprocess.Popen(..., creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW, stdin=DEVNULL, stdout=DEVNULL, stderr=DEVNULL, close_fds=True)`.
   - **POSIX**: `subprocess.Popen(..., start_new_session=True, stdin=DEVNULL, stdout=DEVNULL, stderr=DEVNULL, close_fds=True)`.
6. Exit `0` immediately (< 30ms total hook latency).

---

## 8. Acceptance & Test Plan

### Unit Tests (`shippers/tests/test_agy_shipper.py`)
1. **`agy_statusline.py`**:
   - Ignores `authenticating` ticks (no `email`) without writing files.
   - Maps `email` via `email_map`; hashes unmapped emails when `unmapped_account_policy == "hash"`; never persists raw email into `quota_spool.jsonl` or `account_timeline.json`.
   - Appends to `account_timeline.json` only when the observed account changes (no disk write on unchanged ticks); supports mid-session account switching without retroactive re-attribution.
   - Deduplicates by whole quota snapshot per account: skips when all windows are identical, and emits **all** current windows whenever any single window changes (no periodic duplicate re-emission).
   - Completes in < 100ms with zero network calls.
2. **`agy_hook.py`**:
   - Outputs valid `{}` JSON on `stdout` for `SessionStart` and `Stop` even when config is missing or broken.
   - Respects `min_push_interval_seconds` cooldown.
   - Spawns detached shipper without waiting for it to finish.
3. **`shippers/agy.py`**:
   - Parses `PLANNER_RESPONSE` lines from synthetic `transcript.jsonl`, ignores `USER_INPUT` / `GENERIC`, handles trailing partial lines and malformed mid-file lines.
   - Attributes conversations across two switched accounts (`pro-a`, `pro-b`) and falls back to `unattributed` for pre-existing conversations.
   - Preserves `NULL` vs `0` (`uncached_tokens`, `cache_write_tokens`, `reasoning_tokens` are `null`; `cache_read_tokens: 0` stays `0`).
   - Maps `1970-01-01T00:00:00Z` reset time to `null`.
   - Enforces single-writer lock, exact pending-envelope replay on lost ACK / 302 / 500, and advances cursors only on HTTP `200`.

### Worker & E2E Tests (`pnpm test`, `pnpm test:e2e`)
1. `bilan-ingest` accepts `(agy, usage_buckets)` with `unit_kind: "step"` and `(agy, quota_observations)` for an `agy-*` producer, and rejects cross-scope writes (`codex` / `opencode`) with `403`.
2. **User-visible multi-account Usage acceptance (`bilan-web`)**: On the same machine (`actor_id`) and same `model`, push AGY usage under account `A` and then under account `B`; the Usage UI displays two distinct usage rows/totals (one for `A` and one for `B`) with unit labeled `steps`, without cross-summing with Codex or OpenCode Go.
3. Two distinct producers (`agy-host-a`, `agy-host-b`) pushing `quota_observations` for `(agy, pro-a)` select the single latest valid observation by `sampled_at DESC`, and a snapshot where only `gemini-5h` changed still preserves `gemini-weekly` on the quota card.
4. An on-demand producer (`expected_interval_seconds: 0`) does not show a stale warning when idle.
