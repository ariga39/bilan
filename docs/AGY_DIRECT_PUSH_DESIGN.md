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
- Supports optional scheduled refreshes via the official agy login status and usage commands alongside `statusLine` (`settings.json`), `SessionStart` / `Stop` hooks (`hooks.json`), and local `transcript.jsonl` files.
- Reads AGY callback payloads, official command output and transcript records. Retains and transmits allowlisted usage and quota fields. OAuth tokens, cookies, keychain entries and prompt text are outside the collection contract.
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
        SL["shippers/agy_statusline.py<br/>(synchronous, local only)"]
        HK["shippers/agy_hook.py<br/>(SessionStart + Stop)"]
        SH["shippers/agy.py<br/>(detached background process)"]

        MAP[("account_timeline.json<br/>(conv_id -> account)")]
        QS[("quota_spool.jsonl<br/>(deduped quota snapshots)")]
        TR[("~/.gemini/antigravity-cli/brain/<br/>*/.system_generated/logs/transcript.jsonl")]
        ST[(".bilan-agy-state.json + pending.json<br/>(committed state and outbox)")]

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
   - Wakes the shipper on SessionStart and checks the cooldown on Stop. When due, it spawns `shippers/agy.py` as a detached background process and prints `{}` to `stdout`.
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
   - When a snapshot has dated windows and all their deadlines have passed at capture, skip it after recording account attribution. Ignore epoch sentinels. The dashboard also excludes these snapshots from latest valid selection while retaining the latest attempt.
   - Compare the entire normalized snapshot of (slot, remaining_percent, resets_at) tuples with the last reading for this account and conversation. Ignore unchanged callbacks even when another conversation has advanced the account. Remember a conversation's first reading even if it matches the account's latest snapshot.
   - Emit all windows together only when the account snapshot changes. Without a conversation ID, use account-level deduplication alone. Keep conversation identifiers local. sampled_at records the callback time, not a provider refresh time.

---

## 4. Local Configuration & State Files

Default state directory: `~/.local/state/bilan-agy/` (Linux/macOS) or `%LOCALAPPDATA%\bilan-agy\` (Windows), overridden in order of precedence by `--state-dir`, `BILAN_AGY_STATE_DIR`, or the host configuration's `state_dir`.

### 4.1 Local Host Config (`config.json`)

```json
{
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
  "ship_repo_usage": true,
  "repo_cutover_at": "2026-11-01T00:00:00Z",
  "exclude_repos": ["octocat/demo-app"],
  "allowed_hosts": ["github.com"],
  "statusline_output": ""
}
```

- `ship_repo_usage` defaults to false. Grant the producer `(agy, repo_usage_buckets)` before enabling it. These hourly step buckets provide a separate view of the same usage.
- `repo_cutover_at` includes steps at or after the specified UTC timestamp. When omitted, the shipper saves the earliest recorded repository observation or the current time if none exists.
- `allowed_hosts` limits remote matching to trusted Git hosts (default `["github.com"]`). `exclude_repos` groups matching keys under `__excluded__`.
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
   Each line contains one ingest observation with `sample_id`, `source`, `account`, `observer_machine`, `sampled_at`, `status`, `interval_seconds` and the full normalized `windows` array described in §5.3. Each window carries its metadata in `meta_json`.

3. **`.bilan-agy-state.json`** stores the committed `batch_seq`, file cursors (`files`), seen planner step indices (`steps`), accumulated hourly `buckets` and last push timestamps.
4. **`pending.json`** stores the exact `batches`, acknowledged batch count (`acked`) and next state (`next`). The shipper retries the first unacknowledged batch and commits the next state once all batches receive HTTP 200.
5. **`last_attempt`** is touched immediately before each POST. Its modification time lets the hook check cooldown without loading the full shipper state.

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
      { "source": "agy", "kind": "repo_usage_buckets" },
      { "source": "agy", "kind": "quota_observations" }
    ]
  }
}
```

> **`expected_interval_seconds: 0` (On-Demand / Event-Driven Producer)**:
> Because `agy_hook.py` only runs while `agy` is actively used, a closed laptop will not emit idle heartbeats. Setting `expected_interval_seconds: 0` instructs `bilan-web` to display `last_heartbeat_at` / `last_status` without raising false "stale/offline" alarms when the workstation is idle.

### 5.2 `usage_buckets` Mapping (`source = "agy"`)

Only `transcript.jsonl` lines with `"type": "PLANNER_RESPONSE"` are counted as model steps (user messages, tool results, and `GENERIC` steps are ignored).

| `usage_buckets` column | Value for AGY |
| :--- | :--- |
| `source` | `"agy"` |
| `account` | Mapped account alias from `account_timeline.json` (fallback `"unattributed"`) |
| `actor_kind` | `"machine"` |
| `actor_id` | Configured `machine` alias (e.g., `"win-laptop"`) |
| `model` | Stored raw from `PLANNER_RESPONSE.model` (e.g., `"gemini-4-neon-medium"`, fallback `"unknown"`) |
| `effort` | `""` (stored by the shipper; the read API splits a Gemini low/medium/high suffix into model and effort) |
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

AGY input and cache reads are separate. The cache hit rate divides cache reads by fresh input plus cache reads. API value prices fresh input, cached input and output separately using the base model rate.

**Deduplication and hourly replacements**:
- Within a host, deduplicate steps by `(conversation_id, step_index)`.
- The shipper adds new steps to persisted hourly buckets and sends the complete replacement for each changed bucket. A transcript rescan with `--backfill` skips previously seen steps and preserves their original attribution.
- **Important multi-machine constraint**: Do not file-sync `~/.gemini/antigravity-cli/brain/` across machines that have different `producer_id`s, or those synced transcripts will be counted by both producers.

### 5.3 `quota_observations` & `quota_windows` Mapping (`source = "agy"`)

| Column | Value |
| :--- | :--- |
| `sample_id` | ID assigned at capture and stored in `quota_spool.jsonl` (stable across retries) |
| `source` | `"agy"` |
| `account` | Mapped account alias |
| `observer_machine` | Configured `machine` alias |
| `sampled_at` | UTC ISO-8601 timestamp from `quota_spool.jsonl` |
| `interval_seconds` | `null` (event-driven passive observation) |
| `status` | `"ok"`; ticks without an email or a usable window produce no observation |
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

- `remaining_percent` is the finite fraction clamped to [0, 1], multiplied by 100 and rounded to four decimal places. Missing or invalid fractions give `null`. A clamped value carries `out_of_range: true` in the window metadata.
- `used_percent` is always `null`.
- `resets_at`: `reset_time` if valid RFC3339 and `> 1970-01-01T00:00:00Z`, else `null` (epoch zero means window not yet triggered).
- `meta_json` contains `origin`, `plan_tier` and `agy_version`. The origin is `agy-statusline` for passive callbacks and `agy-usage` for explicit CLI refreshes.

---

## 6. Worker behavior

The ingest Worker resolves the producer from its Bearer token and checks the configured source/kind scopes. AGY usage uses the existing D1 schema with `unit_kind = "step"`.

Usage shows measured AGY steps by account, machine and model. Accounts and units remain distinct in monthly totals and rolling series. With no measured steps, the dashboard omits AGY usage.

With `expected_interval_seconds: 0`, producer health shows `On-demand`. An old heartbeat does not mark the producer stale. Errors remain visible. Quota freshness uses the sample's own timestamp. A direct-push sample has a null interval and is marked stale only once a window's reset time has passed or the sample is older than 24 hours. For each source and account, the quota card takes all windows from the latest valid observation across producers.

---

## 7. Hook detach and cooldown

The hook waits up to 100 ms for stdin and handles `SessionStart` and `Stop`. Session start always wakes the shipper. Stop skips the wake if the last POST attempt is within `min_push_interval_seconds` (default 60). The next wake can collect the remaining transcript steps.

The hook launches `agy.py` with the same config and state directory and `--no-heartbeat`. It detaches the child on Windows and starts a new session on POSIX, with standard streams redirected to the null device. The shipper takes the single-writer lock. The hook returns `{}` without waiting for the upload and records handled errors by exception type in `agy-hook.log` when the state directory is available.

The original callback latency target was under 30 ms. Measured Windows process medians were 99 ms for the status line and 101 ms for the hook.

---

## 8. Acceptance & Test Plan

### Unit Tests (`shippers/tests/test_agy_shipper.py`)
1. **`agy_statusline.py`**:
   - Ignores `authenticating` ticks (no `email`) without writing files.
   - Maps `email` via `email_map`; hashes unmapped emails when `unmapped_account_policy == "hash"`; never persists raw email into `quota_spool.jsonl` or `account_timeline.json`.
   - Appends to `account_timeline.json` only when the observed account changes (no disk write on unchanged ticks); supports mid-session account switching without retroactive re-attribution.
   - Deduplicates by whole quota snapshot per account: skips when all windows are identical, and emits **all** current windows whenever any single window changes (no periodic duplicate re-emission).
   - Captures locally without a network call.
2. **`agy_hook.py`**:
   - Outputs valid `{}` JSON on `stdout` for `SessionStart` and `Stop` even when config is missing or broken.
   - Respects `min_push_interval_seconds` cooldown.
   - Spawns detached shipper without waiting for it to finish.
3. **`shippers/agy.py`**:
   - Parses `PLANNER_RESPONSE` lines from synthetic `transcript.jsonl`, ignores `USER_INPUT` / `GENERIC`, handles trailing partial lines and malformed mid-file lines.
   - Attributes conversations across two switched accounts (`pro-a`, `pro-b`) and uses the global timeline for conversations with no timeline of their own and falls back to `unattributed` when no eligible observation exists.
   - Preserves `NULL` vs `0` (`uncached_tokens`, `cache_write_tokens`, `reasoning_tokens` are `null`; `cache_read_tokens: 0` stays `0`).
   - Maps `1970-01-01T00:00:00Z` reset time to `null`.
   - Enforces single-writer lock, exact pending-envelope replay on lost ACK / 302 / 500, and advances cursors only on HTTP `200`.

### Worker & E2E Tests (`pnpm test`, `pnpm test:e2e`)
1. `bilan-ingest` accepts `(agy, usage_buckets)` with `unit_kind: "step"` and `(agy, quota_observations)` for an `agy-*` producer, and rejects cross-scope writes (`codex` / `opencode`) with `403`.
2. **User-visible multi-account Usage acceptance (`bilan-web`)**: On the same machine (`actor_id`) and same `model`, push AGY usage under account `A` and then under account `B`; the Usage UI displays two distinct usage rows/totals (one for `A` and one for `B`) with unit labeled `steps`, without cross-summing with Codex or OpenCode Go.
3. Two distinct producers (`agy-host-a`, `agy-host-b`) pushing `quota_observations` for `(agy, pro-a)` select the single latest valid observation by `sampled_at DESC`, and a snapshot where only `gemini-5h` changed still preserves `gemini-weekly` on the quota card.
4. An on-demand producer (`expected_interval_seconds: 0`) does not show a stale warning when idle.
