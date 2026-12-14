# GitHub PR & Repo Activity Reports and Token Repo Attribution — Design Specification

> Status: **Proposed design (extension to v1, aligned after independent Codex review)**.
> Tracking issue: `#75`.
> Target repo: `bilan` (reuses `bilan-ingest`, shared D1 database, `bilan-web`, `@bilan/shared`, `@bilan/ui`, and `shippers/common.py`).
> Principle: **Keep development output and AI resource input under one personal roof without compromising accounting integrity or two-Worker read/write isolation.**

---

## 1. Motivation & Product Positioning

`bilan` currently answers *"How much AI capacity, token volume, and API-equivalent value am I consuming?"* (`Overview` · `Usage` · `Quotas`). When running multiple AI coding agents in parallel across several repositories and git worktrees, the immediate companion questions are:

1. **Daily / rolling GitHub PR status**: What PRs were opened, merged, or closed today (or in the last 7d / 30d), across how many repositories, and with what diff volume (`+additions / -deletions`)?
2. **Action queue ("Needs attention")**: Which currently open PRs require human intervention right now — merge conflicts, failing CI checks, review changes requested, or verified green and ready to merge?
3. **Per-repository scorecard ("Repo report")**: For each repository over the selected period, how many PRs shipped alongside how many tokens and how much API-equivalent USD were invested — and how much of total AI usage is attributed locally vs. matched against gateway totals?

### Why Inside `bilan` (Same Repo, Shared D1, Clean Internal Domain Boundaries)

Because `bilan` is primarily a personal AI development & consumption workbook rather than a multi-tenant public SaaS:

- **Unified daily workflow**: Viewing AI spend, subscription quota health, open PRs needing attention, and per-repo AI investment in one authenticated dashboard avoids maintaining a second Worker stack, second D1 database, and cross-service bindings.
- **Preserved isolation**: GitHub activity and repo-attributed usage live in dedicated D1 tables, dedicated ingest/query modules, and a dedicated `/activity` route. Existing `usage_buckets`, `/usage`, and `/quotas/weekly-value` remain untouched.
- **Preserved security boundary**: `bilan-ingest` holds all GitHub credentials (`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_SYNC_CONFIG_JSON`) and owns all writes; `bilan-web` remains strictly read-only behind Cloudflare Access with `workers_dev = false`, `preview_urls = false`, zero write routes, and zero upstream credentials.

### Explicit Non-Goals (Deferred to Later Phases)

- **Exact per-PR token attribution** in Phase 1: A single agent session frequently spans multiple PRs, exploratory discussions, and branch switches. Attributing an entire session to one PR would fabricate precision. (See §7 for the Phase 2 branch-level path.)
- **Modifying upstream gateways** (`debitmetre`, `orihsus`, `telemetre`): Out of scope for `bilan` tasks; Phase 1 repo attribution works strictly from existing local client telemetry and unmodified `agy` / Codex interfaces.
- **Per-repo GitHub Actions workflows or per-repo manual webhooks**: One GitHub App installed on the personal account + each specified org handles real-time push across all selected/all repositories.
- **Subscribing to Git `push` webhooks / `Contents: Read-only`**: `bilan` only tracks PR status, reviews, and CI checks; it does not need repository content access (`Contents: Read-only`). Base-branch-induced merge conflict changes are refreshed by the 30-minute reconciliation pass.
- **Immutable PR lifecycle event history**: Phase 1 stores the **latest PR snapshot state** (not every historical close→reopen transition).
- **Storing PR descriptions, diffs, review comment bodies, commit messages, or raw local filesystem paths**: Never persisted in D1 (privacy & storage-bound invariant).
- **Automated PR actions** (merging, approving, rerunning CI from `bilan-web`): `bilan-web` remains strictly read-only; action items link directly to GitHub.

---

## 2. System Architecture

```mermaid
flowchart LR
    subgraph Hosts["Workstations (1..N machines)"]
        CX["shippers/codex_repo.py<br/>(~/.codex/sessions/**/*.jsonl)"]
        AG["shippers/agy_statusline.py + agy.py<br/>(statusLine cwd + transcript.jsonl)"]
        OC["shippers/opencode_repo.py (Phase 1b)<br/>(opencode.db)"]
        GR["shippers/git_repo.py<br/>(local cwd/worktree -> canonical repo_key)"]
        CX --> GR
        AG --> GR
        OC --> GR
    end

    subgraph External["External APIs"]
        GH["GitHub App (Any account, unlisted)<br/>Installed on Personal Account + Configured Orgs<br/>Webhooks + GraphQL API"]
    end

    subgraph CF["Cloudflare Account (Shared D1)"]
        subgraph WritePlane["bilan-ingest (Write-only)"]
            Ingest["POST /api/v1/ingest<br/>(repo_usage_buckets scope)"]
            Webhook["POST /api/v1/webhooks/github<br/>(Raw HMAC-SHA256 + Owner/Install Allowlist)"]
            Cron["Existing Cron (*/30 * * * *)<br/>Resumable Multi-Owner Reconciliation"]
        end

        D1[("Cloudflare D1<br/>github_installations<br/>github_repositories<br/>github_pull_requests<br/>github_pending_refreshes<br/>sync_cursors<br/>repo_usage_buckets<br/>+ existing v1 tables")]

        subgraph ReadPlane["bilan-web (Read-only)"]
            Access["Cloudflare Access<br/>(Custom Domain Only)"]
            ReadAPI["GET /api/v1/activity/*<br/>+ SSR /activity Route"]
        end
    end

    CX -->|HTTPS Push| Ingest
    AG -->|HTTPS Push| Ingest
    OC -->|HTTPS Push| Ingest
    GH -->|Real-time Webhook Push| Webhook
    Webhook -->|Enqueue + 1-PR GraphQL Hydrate| GH
    Cron -->|30m Reconcile, Retry & Backfill| GH

    Ingest --> D1
    Webhook --> D1
    Cron --> D1
    User["Browser"] --> Access --> ReadAPI --> D1
```

### Key Architectural Guarantees

1. **Zero Interference with Existing Accounting**:
   - Repo-attributed token usage is written to a dedicated table (`repo_usage_buckets`), **not** mixed into `usage_buckets`.
   - Existing `usage_buckets`, Overview monthly usage, `/usage`, and `/quotas/weekly-value` (including `debitmetre` replay intervals) keep their exact schemas and invariants with zero double-counting risk.
2. **Local-Only Path-to-Repo Normalization**:
   - Raw filesystem paths (`cwd`) are resolved on the host by `shippers/git_repo.py` into canonical `repo_key` strings (e.g., `octocat/demo-app`). Raw paths, credentials, `file://` URLs, UNC paths, and query strings are stripped/rejected locally and rejected again by `bilan-ingest`.
3. **Read/Write Credential Split**:
   - `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, and `GITHUB_SYNC_CONFIG_JSON` live exclusively in `bilan-ingest` Secrets/Vars.
   - `bilan-web` has zero GitHub credentials and performs zero outbound network requests.
4. **Honest Attribution & Cross-Basis Reconciliation**:
   - Token and unit counts are **never** summed across incompatible `(source, accounting_basis, unit_kind)` tuples — including `priced_units` and `eligible_units`.
   - Local attribution share (`known_repo / all_local`, same basis) is strictly separated from client-vs-gateway volume comparison (`comparable_local / matched_gateway`, cross-basis, never clamped to 100%, never subtracted).

---

## 3. Part A — GitHub PR & Repo Activity Collection

### 3.1 Multi-Owner Scope & Push-First Transport (GitHub App Webhook + Resumable Reconciliation)

#### Target Scope: Personal Account + Specified Organizations

Activity tracking covers all PRs across:
- Repositories under the operator's personal account, and
- Repositories under explicitly allowlisted GitHub organizations (`allowed_owners`),
with optional `exclude_repos` and `include_private` policy enforced consistently across **webhook ingress, GraphQL hydration, reconciliation Cron, and read queries**. All PRs in allowlisted owners are displayed directly with no `mine / all` author filtering.

#### GitHub App Visibility, Permissions & Installation Model

- **Why a GitHub App beats PATs or per-repo webhooks**:
  - A GitHub Fine-grained PAT is restricted to a **single resource owner** (cannot span personal account + multiple orgs with one token), while a classic PAT requires overly broad write-capable `repo` scope.
  - Personal GitHub accounts have no account-level webhook. Installing one GitHub App on the personal account and each target org delivers real-time events to a single endpoint (`POST /api/v1/webhooks/github`) and mints 1-hour read-only installation tokens per owner.
- **Public installability vs. strict server allowlist**:
  - GitHub prevents personal-owned Apps set to *"Only on this account"* from being installed on other organizations. Therefore, the App must use **"Any account"** (unlisted, not on Marketplace — note that GitHub still treats an *"Any account"* App as publicly installable by URL).
  - Security is enforced strictly in `bilan-ingest`: every webhook and reconciliation pass requires both an allowlisted `owner` (`login` or configured `orgs`) **and** (when configured) an allowlisted numeric `installation_id`. Unknown installations are rejected with `403` and never stored or queried.
  - Installing with **"All repositories"** covers current and future repositories automatically; **"Selected repositories"** covers only explicitly granted repos (new repos added later trigger `installation_repositories` `added` and are backfilled on receipt/reconciliation).
- **Minimal Read-Only Permissions (zero source-code read)**:
  - `Metadata`: Read-only
  - `Pull requests`: Read-only
  - `Checks`: Read-only
  - `Commit statuses`: Read-only

#### Configuration (`bilan-ingest` Secrets / Vars Only)

- **`GITHUB_APP_ID`** (Secret/Var): Numeric GitHub App ID.
- **`GITHUB_APP_PRIVATE_KEY`** (Secret): PEM-encoded PKCS#8 private key for signing 10-minute App JWTs (`RS256` via Web Crypto `crypto.subtle`) and exchanging for 1-hour per-installation tokens (`POST /app/installations/{installation_id}/access_tokens`).
- **`GITHUB_WEBHOOK_SECRET`** (Secret): Shared secret for `X-Hub-Signature-256`.
- **`GITHUB_SYNC_CONFIG_JSON`** (Secret/Var, omitted when GitHub sync is disabled):
  ```json
  {
    "allowed_owners": [
      { "login": "demo-user", "type": "user", "installation_id": 100001 },
      { "login": "acme-org", "type": "org", "installation_id": 100002 }
    ],
    "include_private": true,
    "exclude_repos": [],
    "initial_backfill_days": 30
  }
  ```
  *(If `installation_id` is omitted during initial bootstrap, `bilan-ingest` matches by case-insensitive `login` + `type` and records the numeric `owner_github_id` and `installation_id` in `github_installations`; pinning `installation_id` is recommended for defense in depth.)*

#### Real-Time Push Flow (`POST /api/v1/webhooks/github` on `bilan-ingest`)

1. **Bounded Raw Signature Verification Before JSON Parsing**:
   - Enforce max raw body size (1 MiB, returning `413` if exceeded).
   - Compute HMAC-SHA256 over the **raw body bytes** with `GITHUB_WEBHOOK_SECRET` and constant-time compare against `X-Hub-Signature-256`; reject missing/invalid signatures with `401` before parsing JSON.
   - Never log raw webhook bodies or secrets in errors (`producers.last_error` stays sanitized and bounded).
2. **Atomic Delivery Receipt, Event Routing & Revision Reservation**:
   - Read `X-GitHub-Delivery` and `X-GitHub-Event`.
   - Persist delivery receipt (`github_webhook_deliveries`) **atomically in the same D1 `batch()`** as the coalesced enqueue / `PENDING` invalidation / revocation state change and monotonic `sync_revision` increment (already-seen deliveries no-op via `ON CONFLICT DO NOTHING` and return `200 { "status": "duplicate" }`).
   - Handle repository-less lifecycle events before requiring `payload.repository`:
     - `ping` → `200 { "status": "ok" }`.
     - `installation` (`deleted`, `suspend`, `unsuspend`, `created`) → verify allowlisted `installation.id` / `installation.account.login`; update `github_installations.status` (`active | suspended | removed`), bump revocation revision, and drop pending refreshes for suspended/removed installations. Suspended/deleted installations immediately hide their repos/PRs from read queries.
     - `installation_repositories` (`added`, `removed`) → verify allowlisted installation; mark removed repos inactive (`is_accessible = 0`, immediately hidden on read, and delete their `github_pending_refreshes`) and enqueue newly added repos for backfill.
   - For repository-scoped events, verify `installation.id` + `repository.owner.login` against `allowed_owners` (`403` on unauthorized owner/installation) and enforce `include_private` + `exclude_repos` (`202 { "status": "ignored" }` if excluded).
3. **Coalesced Durable Refresh + Fast Response + Noise Filtering**:

   | GitHub Event | Triggered Actions | Handling |
   | :--- | :--- | :--- |
   | `pull_request` | `opened`, `edited`, `closed`, `reopened`, `synchronize`, `converted_to_draft`, `ready_for_review`, `labeled`, `unlabeled` | Atomically record delivery + increment `sync_revision` + coalesce `(installation_id, repo_github_id, pr_number, sync_revision)` in `github_pending_refreshes`, then attempt bounded 1-PR GraphQL hydration for that reserved revision before responding `200` (if hydration fails or returns `mergeable = UNKNOWN`, Cron retries with backoff) |
   | `pull_request_review` | `submitted`, `dismissed` | Atomically reserve `sync_revision` + enqueue + hydrate single PR |
   | `check_suite` | `completed`, `requested`, `rerequested` | For `requested`/`rerequested`: atomically record delivery + increment `sync_revision` + set matching open PRs' `ci_state = 'PENDING'` (for that `head_sha`) to immediately invalidate cached `ready_to_merge`; for `completed`: resolve PRs via `check_suite.pull_requests` **or** D1 lookup by `(repo_github_id, head_sha)` (handles fork PRs & empty `pull_requests` arrays), atomically reserve `sync_revision` + enqueue + hydrate up to a bounded fanout (max 10 PRs inline, overflow queued for Cron) |
   | `status` | `pending`, `success`, `failure`, `error` | On `pending`: atomically bump `sync_revision` + clear stale green on matching `(repo_github_id, head_sha)` open PRs; on terminal state: reserve `sync_revision` + enqueue + hydrate matching open PRs |
   | `repository` | `renamed`, `transferred`, `archived`, `unarchived`, `privatized`, `publicized`, `deleted` | Update `github_repositories` by stable `repo_github_id` (updating mutable `repo_key`/`full_name` on rename, marking `is_accessible = 0` and clearing pending refreshes on delete or transfer out of allowlisted owners) |
   | Everything else | — | `202 { "status": "ignored" }` with zero outbound calls and zero D1 writes |

4. **Ordered Revision Guard (Preventing Delayed Cron Overwriting Newer Webhook)**:
   - Wall-clock `synced_at >=` alone is unsafe: Cron fetch A may start before Webhook B arrives (committing a `PENDING` invalidation or new head), then finish later (or within the same second) and overwrite B or clear B's pending work.
   - Instead, every writer reserves/reads an ordered monotonic `sync_revision` **before** fetching from GitHub (webhooks reserve a new revision atomically with delivery receipt + enqueue/invalidation; Cron reads the PR's current `sync_revision` before its fetch; revocation/pending invalidation increments `sync_revision`).
   - Both the PR upsert (`WHERE github_pull_requests.sync_revision <= excluded.sync_revision` AND the parent repo/installation is still active & accessible) **and** pending-refresh dequeue (`DELETE FROM github_pending_refreshes WHERE repo_github_id = ? AND pr_number = ? AND sync_revision = ?`) are **conditional on that reserved `sync_revision` and active membership**. A delayed Cron A completing after Webhook B is a safe no-op and never dequeues B's work.
   - Updates `producers` (`producer_id = 'github-webhook'`, `mode = 'push'`, `expected_interval_seconds = 0`).

#### Resumable Multi-Owner Reconciliation Cron (`pull-github` on `bilan-ingest`)

Runs inside `bilan-ingest`'s existing `*/30 * * * *` Cron slot (under `Promise.allSettled`, isolated from balance pullers; zero new Cloudflare Cron triggers).

1. **Configured-Owner Seeding, Paginated Installation Discovery & Complete Repository Inventory**:
   - Upserts every owner in `GITHUB_SYNC_CONFIG_JSON.allowed_owners` into `github_configured_owners` (removing any owner dropped from config) so `bilan-web` — which cannot inspect `bilan-ingest` config — surfaces configured-but-never-installed owners as `incomplete` in `sync_coverage`.
   - Paginates `GET /app/installations` (all pages), inspects `suspended_at` to record `status = 'suspended'`, intersects strictly with `allowed_owners`, and marks previously active installations absent from GitHub or removed from config as `status = 'removed'` (and clears their `github_pending_refreshes`).
   - For each active installation, paginates `GET /installation/repositories` to reconcile the full accessible repository inventory, **re-applying current `include_private` and `exclude_repos` config to all existing `github_repositories` rows** (so newly excluded or private closed PRs disappear immediately on read).
   - Marks previously stored repositories as `is_accessible = 0` (and deletes their pending refreshes) **only** after a complete, error-free inventory pagination for that installation; partial inventory failures never hide still-accessible repos and instead mark that owner's sync coverage incomplete.
2. **Drain Pending Webhook Refreshes First**:
   - Processes `github_pending_refreshes` rows for active, accessible, non-excluded repos (retries from failed webhook hydrations, `mergeable = UNKNOWN` retries with capped retry count, and newly added repo backfills) using each row's reserved `sync_revision` for conditional write & conditional dequeue.
3. **Fair Per-Installation Resumable Sync (`sync_cursors`)**:
   - Stores **two separate fields** per installation in `sync_cursors` (`producer_id = 'pull-github:<installation_id>'`):
     - `completed_watermark`: last fully completed `updated_at` timestamp (advances **only** after all pages of a sweep succeed with zero partial errors);
     - `in_progress_json`: `{ phase, window_start, window_end, cursor, processed_count }` for resumable multi-tick execution.
   - **Fair round-robin budget**: Allocates a bounded page budget per installation per tick so a high-volume org cannot starve the personal account or other orgs.
   - **Handling >1,000 GitHub Search cap & tie timestamps**:
     - If a bounded time window `[window_start, window_end]` reports `issueCount > 900`, bisect the time window (`[start, mid]` + `[mid, end]`), stopping bisection at **1-second** granularity; if an unsplittable 1-second tie still exceeds 900 results, fall back to per-repo PR pagination or explicitly mark that owner's sync coverage incomplete.
     - Overlap by 15 minutes on `completed_watermark` and deduplicate by stable `github_id` so same-second tie timestamps are never skipped.
   - **Enforce `include_private` & `exclude_repos`** on every returned node before writing to D1.
4. **Safe Stale-Open Reconciliation (Zero False Closures, Draining >50 IDs)**:
   - Only runs for an installation when its Pass 1 open-PR sweep completed **untruncated and without GraphQL errors**.
   - Collects previously `OPEN` D1 PRs for that installation absent from the open sweep, and drains them in chunks of 50 via GraphQL `nodes(ids: [...])` (across ticks if >50).
   - **Strict error distinction**:
     - Valid node with `state IN ('MERGED', 'CLOSED')` → update state/timestamps.
     - `node === null` with explicit `NOT_FOUND` and no auth/rate error → mark `is_accessible = 0` (deleted/transferred/revoked).
     - `FORBIDDEN`, rate-limit, partial GraphQL `errors`, or network failure → **do not** infer closure; keep row intact and record installation sync error so the UI suppresses false "all clear" badges!
5. **Owner Coverage & Producer Health**:
   - Records overall liveness in `producers` (`producer_id = 'pull-github'`, `mode = 'pull'`, `expected_interval_seconds = 1800`) **and** per-owner `last_full_sync_at` / `last_status` / `last_error` in `github_installations` so `bilan-web` knows whether coverage across all configured owners is complete and fresh.

#### Fields Extracted per PR (Allowlisted Metadata Only)

- Repository: `databaseId` / `id` (stable `repo_github_id`), `nameWithOwner`, `isPrivate`, `isArchived`, `defaultBranchRef.name`, `url`, `pushedAt`
- PR identity: `id` (unique GraphQL node ID `github_id`), `number`, `title` (bounded <= 256 chars), `url`, `state` (`OPEN | MERGED | CLOSED`), `isDraft`
- Author & branches: `author.login` (**nullable** — deleted GitHub users return `null`), `author.id` (nullable), `author.__typename` (`Bot` / `Mannequin` → `author_is_bot = 1`), `headRefName`, `baseRefName`, `headRefOid`
- Diff stats: `additions`, `deletions`, `changedFiles` (nullable if absent; never fabricated as `0`)
- Actionable signals:
  - `mergeable` (`MERGEABLE | CONFLICTING | UNKNOWN`)
  - `mergeStateStatus` (`CLEAN | DIRTY | BLOCKED | BEHIND | UNSTABLE | DRAFT | HAS_HOOKS | UNKNOWN`)
  - `reviewDecision` (`APPROVED | CHANGES_REQUESTED | REVIEW_REQUIRED | null`)
  - `statusCheckRollup`: `ci_state` (`SUCCESS | FAILURE | ERROR | PENDING | EXPECTED | NONE | null`) — **`NONE`** explicitly represents a fetched head commit with zero configured check runs/statuses (`totalCount === 0`), strictly distinct from **`null`** (status rollup unavailable/unfetched) — plus `ci_head_sha` and up to 5 failing check names in `failed_checks_json`
- Timestamps: `createdAt`, `updatedAt`, `mergedAt`, `closedAt` (UTC ISO-8601 `YYYY-MM-DDTHH:MM:SSZ`)

### 3.2 "Needs Attention" Classification Rules (Strict, Computed Purely on Read)

The queue and its counts include accessible open PRs **created within the selected window**. Overview uses today in the selected timezone. Updates to older PRs cannot bring them back into the queue. Classification uses the current D1 snapshot and these rules in `packages/shared`.

| Reason Code | Condition | Priority |
| :--- | :--- | :---: |
| `merge_conflict` | `mergeable = 'CONFLICTING'` OR `merge_state_status = 'DIRTY'` | 1 (highest) |
| `ci_failed` | `ci_state IN ('FAILURE', 'ERROR')` AND `ci_head_sha = head_sha` | 2 |
| `changes_requested` | `review_decision = 'CHANGES_REQUESTED'` | 3 |
| `ready_to_merge` | `is_draft = 0` AND `mergeable = 'MERGEABLE'` AND `merge_state_status = 'CLEAN'` AND (`review_decision IS NULL` OR `review_decision = 'APPROVED'`) AND `ci_head_sha = head_sha` AND `ci_state IN ('SUCCESS', 'NONE')` | 4 |

- **Why strict `ready_to_merge`?** Requiring affirmative `MERGEABLE` + `CLEAN` + current-head `SUCCESS|NONE` prevents falsely marking an `APPROVED` PR as ready when branch protection is `BLOCKED`, base is `BEHIND`, mergeability is `UNKNOWN`, or a CI rerun is `PENDING`.
- A single PR may carry multiple negative reasons simultaneously (`merge_conflict` + `ci_failed` + `changes_requested`); all matching badges are returned.
- Open PRs with none of the four reasons (including `PENDING` checks, `BLOCKED`/`BEHIND`/`UNKNOWN` states, or quiet drafts) are classified as `pending` (shown behind a `Show pending & drafts` toggle with their factual badges).
- An empty queue can report that no new PRs need attention only with fresh, complete sync coverage.

### 3.3 Visibility, Exclusion & Revocation Policy

- Read queries in `bilan-web` join `github_pull_requests` → `github_repositories` → `github_installations` → `github_configured_owners` and filter strictly to `github_installations.status = 'active'` AND `github_repositories.is_accessible = 1` AND `github_repositories.is_excluded = 0`.
- When an installation is uninstalled/suspended, a repo is removed/transferred/deleted, or `exclude_repos` / `include_private: false` is updated, affected private metadata disappears from read responses **immediately** on the next webhook or reconciliation pass, and pending refreshes for those repos are deleted.
- Cron and accepted webhook deliveries mirror `exclude_repos` into `github_excluded_repos` as `config_excluded`, including keys never seen in inventory. They remove stale configuration entries. Duplicate deliveries cannot change this policy.
- Before purging a private repository that lost access or whose installation became inactive, reconciliation writes a `revoked` record in the same D1 batch. The primary key `(repo_key, reason)` lets `config_excluded` and `revoked` coexist. Removing a temporary configuration exclusion preserves any revocation. Restoring access clears only the revocation. A visible replacement takes precedence over stale records for the same key.
- Usage for repositories in `exclude_repos` (`config_excluded`) and revoked private repositories (`revoked`) stays in `__excluded__` alongside host exclusions, even after inventory cleanup. Tombstone keys stay server-side.
- When `include_private: false` alone excludes a private repository from PR sync, the webhook hides its PRs and cancels pending refreshes while preserving repository access. Usage stays in `__excluded__` while the excluded inventory row exists. Once reconciliation removes that row, usage falls back to first/last-character masking (§4.3) because this policy creates no tombstone.

---

## 4. Part B — Token Repo Attribution

### 4.1 Canonical Repository Identity (`shippers/git_repo.py`)

All repo-attribution shippers share one pure-stdlib Python module (`shippers/git_repo.py`, zero subprocesses in hot paths, zero third-party dependencies):

1. **Resolution precedence (fixes mid-session directory switches)**:
   - Always resolve from the **active turn/step `cwd`** first by walking upward to locate `.git`:
     - If `.git` is a directory, read `<root>/.git/config`.
     - If `.git` is a **worktree pointer file** (`gitdir: <path>`), resolve `<gitdir>`, follow `<gitdir>/commondir` if present, and read `<commondir>/config`. Every git worktree resolves to the exact same canonical repository as the main clone.
     - Extract `[remote "origin"] url` (falling back to `upstream`, then the first declared remote).
   - Use an explicit session-level remote URL (e.g., Codex `session_meta.git.repository_url`) **only** when the active turn's `cwd` matches `session_meta.cwd` (or `turn_context.cwd` is absent). If `turn_context.cwd` changed to a different directory (or a worktree was deleted before scan and cannot be resolved), never let the original session remote override the new turn — emit `__unattributed__` instead.
2. **Strict URL canonicalization & host allowlist**:
   - Reject `file://`, Windows drive paths (`C:\...`), UNC paths (`\\server\...`), relative paths, and any URL containing query strings or fragments. Strip embedded credentials (`user:pass@`) before parsing and never emit them.
   - Support HTTPS (`https://github.com/Owner/Repo.git`), standard SSH (`git@github.com:Owner/Repo.git`), `ssh://git@github.com/Owner/Repo.git`, and port-443 SSH (`ssh://git@ssh.github.com:443/Owner/Repo.git` → canonical host `github.com`).
   - **Host allowlist**: Default `allowed_hosts = ["github.com"]` (additional self-hosted Git hosts must be explicitly allowlisted in local shipper config).
   - **GitHub remotes** (`github.com`): canonicalize to **`owner/repo`** (lowercase, exactly two path segments), matching `github_repositories.repo_key` 1:1.
   - **Allowlisted non-GitHub remotes**: canonicalize to **`<host>/<owner>/<repo>`** (lowercase).
3. **Collision-Free Namespaces & Privacy Boundary (No Raw Paths Ever Sent)**:
   - Optional host-local `path_repo_map` maps a local directory prefix to a reserved alias namespace **`alias:<slug>`** (`repo_match_kind = 'alias'`, e.g., `alias:scratchpad`) — never `local/<slug>`, which could collide with a real GitHub user named `local`.
   - Optional host-local `exclude_repos` / `redact_repos` lets an operator map specific private repositories to `__excluded__` (`repo_match_kind = 'excluded'`) so their names never leave the workstation in usage payloads.
   - Local git repo with no remote and no alias: `repo_key = "__local__"`, `repo_match_kind = "local_no_remote"`.
   - Missing/non-git/deleted-worktree/disallowed-host workspace: `repo_key = "__unattributed__"`, `repo_match_kind = "unattributed"`.
   - **Hard rule**: Raw OS paths never leave the host and are rejected by `bilan-ingest` `(repo_key, repo_match_kind)` validation (§5.2).

### 4.2 Per-Source Collection Strategy

| Source | Shipper | Local Input | `accounting_basis` | `unit_kind` | Historical Backfill | Relation to `usage_buckets` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Codex** (`codex`) | New `shippers/codex_repo.py` | `~/.codex/sessions/**/*.jsonl` | `codex-rollout-v1` | `response` | **Full backfill** from existing session logs | Cross-basis comparison vs. `debitmetre` (`debitmetre-audit-v1`) |
| **AGY** (`agy`) | Extended `shippers/agy_statusline.py` + `shippers/agy.py` | `statusLine.cwd` (`repo_timeline.json`) + `transcript.jsonl` | `agy-transcript-v1` | `step` | Going forward from cutover; pre-cutover steps are uncollected for repo attribution | Same source & basis for post-cutover steps |
| **OpenCode Go** (`opencode`) | Optional `shippers/opencode_repo.py` (Slice 4) | Local `opencode.db` (`project`, `session`, `message`) | `opencode-local-v1` | `message` | Where local DB exists | Cross-basis comparison vs. `orihsus` (`orihsus-audit-v1`) |

#### 4.2.1 Codex Workstation Shipper (`shippers/codex_repo.py`)

Empirically verified against local Codex rollout logs (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`):

- **`session_meta`** provides `id`, `cwd`, `cli_version`, `model_provider`, and `git.repository_url`.
- **`turn_context`** provides per-turn `cwd`, `model`, and `effort`.
- **`event_msg` (`payload.type == "token_count"`)** provides UTC `timestamp`, `info.total_token_usage`, and `info.last_token_usage` (`input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens`, `reasoning_output_tokens`, `total_tokens`), matching OpenAI Responses API / `debitmetre` semantics (`input_tokens` includes `cached_input_tokens`; `output_tokens` includes `reasoning_output_tokens`).
- **Cumulative Multi-File Bucket Persistence (Mandatory for Replacement Upserts)**:
  - Because `bilan-ingest` performs **absolute replacement upserts** per bucket key (not additive deltas), if Session File A contributes 10 responses and Session File B contributes 20 responses to the same hourly key `(repo_key, model, effort, bucket_start)`, pushing only File B's 20 would overwrite 30 with 20.
  - Therefore, `codex_repo.py` maintains a **persisted cumulative bucket map** across all scanned rollout files (keyed identically to D1's `repo_usage_buckets` PK) and pushes the **complete accumulated hourly total** for every touched key — plus zero-unit tombstones if a backfill/re-scan removes contributions from an old key — using the exact persisted pending-outbox & monotonic `batch_seq` retry pattern from `shippers/common.py` and `shippers/agy.py`.
- **Counter Integrity & Edge-Case Handling**:
  - Skip unchanged files by persisted `(file_identity, size, mtime_ns)`.
  - Deduplicate repeated `token_count` events whose `total_token_usage` equals `last_total_usage`.
  - Use `last_token_usage` when `total_token_usage` strictly advances by the matching increment. If `total_token_usage` decreases (e.g., reset/truncated/corrupted stream) or jumps unexpectedly beyond `last_token_usage` (missed intermediate events or forked/resumed prefix), **do not** fabricate a single response or assign an accumulated unattributed gap to the last turn: record the single valid `last_token_usage` if consistent, or mark `coverage_gaps` / skip anomalous deltas transparently (covered by explicit unit test fixtures).
  - Preserve `NULL` vs `0` for `cache_write_tokens` and `reasoning_tokens`.
  - Support optional `allowed_model_providers` filter (default: track `model_provider` metadata / configurable filter such as `["debitmetre"]` for apples-to-apples gateway comparison).
  - One logical `producer_id` per workstation (e.g., `codex-repo-win-laptop`), `expected_interval_seconds: 0`, scoped exclusively to `[{ "source": "codex", "kind": "repo_usage_buckets" }]`. Never file-sync `~/.codex/sessions/` across machines with distinct `producer_id`s.

#### 4.2.2 AGY Repo Attribution (`shippers/agy_statusline.py` + `shippers/agy.py`)

- **Capture before `email` gating**: In `shippers/agy_statusline.py`, resolve `tick.get("cwd")` via `shippers/git_repo.py` and update `repo_timeline.json` **before** the existing `if not email: return` guard (so repo attribution works even on early startup ticks before `email` arrives, while keeping zero network I/O and write-only-on-change semantics per `conversation_id`).
- **Cutover & historical steps**:
  - Existing `shippers/agy.py` skips previously committed `(conversation_id, step_index)` entries during normal runs and backfills.
  - Record an explicit `repo_attribution_started_at` cutover timestamp in local state (or distinguish pre-cutover hours without `repo_usage_buckets` from post-cutover `__unattributed__` rows). Never falsely present pre-cutover AGY hours as 100% repo-attributed.
  - `agy.py` maintains a cumulative `repo_buckets` state map (pre-aggregated across accounts per `(repo_key, model, bucket_start)` — keeping `account` out of `repo_usage_buckets` to bound cardinality) and emits both `usage_buckets` and `repo_usage_buckets` (`source = "agy"`, `accounting_basis = "agy-transcript-v1"`, `unit_kind = "step"`).
  - **Batching atomicity**: Because `bilan-ingest` enforces 500 rows / 512 KiB per envelope, atomicity is guaranteed **per envelope**, not across multi-envelope flushes. If a large flush spans multiple envelopes, `usage_buckets` and `repo_usage_buckets` may temporarily differ mid-flush; read reconciliation exposes any temporary mismatch honestly until the remaining envelopes commit.
  - Producer config adds `{ "source": "agy", "kind": "repo_usage_buckets" }` to `agy-<machine>`.

#### 4.2.3 OpenCode Go (Slice 4, Optional)

`shippers/opencode_repo.py` reads local `opencode.db` (`project`, `session`, `message`), resolves `project.worktree` / `session.directory` via `shippers/git_repo.py`, and emits cumulative `repo_usage_buckets` (`source = "opencode"`, `accounting_basis = "opencode-local-v1"`, `unit_kind = "message"`). Until configured, OpenCode Go appears in the reconciliation footer as uncollected for repo attribution (never `0`).

### 4.3 Valuation & Honest Reconciliation Rules

With GitHub configured, the server rewrites two-segment GitHub remotes before grouping, sorting usage-only rows or applying the repository filter. Visible keys keep their names. After exclusions (§3.3), unlisted remotes use `masked:<display>`. Configured owner logins remain visible because coverage already lists them. Other owners and all unlisted repository names retain only the first and last Unicode code points separated by `…`. Two code points become the first plus `…`, and shorter segments become `…`. Aliases and host-qualified remotes keep their keys.

The report shows masked names without the prefix, with a private indicator and no link. Only the masked key selects the group. For example, `acme/alpha` and `acme/arena` share `masked:acme/a…a` with no hash or per-repository identifier. Their usage counts as named attribution, with separate counters and pricing coverage per source, accounting basis and unit kind. Filtering changes the attributed estimate while local and gateway comparisons retain fleet-wide denominators.

1. **Server-side USD valuation reuse**:
   - `bilan-web` values `repo_usage_buckets` with existing `resolveRate()` + `bucketValue()` (`packages/shared/src/valuation.ts`) against D1 `model_rates` and `model_rate_aliases` at each row's `bucket_start` (`codex-auto-review` stays excluded at `$0`).
2. **Strict Unit & Basis Separation (No Incompatible Sums)**:
   - Within each repo row, `unit_count`, `priced_units`, `eligible_units`, `coverage_gaps`, and all token columns exist **only** inside `by_source[]` keyed by `(source, accounting_basis, unit_kind)`. There is **no** cross-source `priced_units` or `eligible_units` aggregate.
   - **Documented repo-level USD roll-up**: A repo row may display a combined `estimated_usd` summing each source's server-computed USD valuation (common USD currency unit) **only** alongside explicit `valuation_status` (`complete | partial | unavailable`), `missing_models`, and the full per-source breakdown — never hiding partial or unpriced sources.
3. **Two Distinct Reconciliation Metrics (Per Active Source)**:
   For each active source (`codex`, `agy`, `opencode`) over the exact `[range_start, range_end)` window:
   - **`local_attribution_share`** (same basis — always apples-to-apples):
     - `named_repo_local_units / all_local_units` (and token/USD share when counters are complete; `null` when `all_local_units === 0` or counters incomplete).
     - Explicitly breaks out `named_repos`, `__local__`, `__excluded__`, and `__unattributed__`.
   - **`client_vs_gateway_fleet_comparison`** (cross-basis fleet-wide diagnostic for `codex` vs. `debitmetre-audit-v1` and `opencode` vs. `orihsus-audit-v1`; exact match check for post-cutover `agy`):
     - Compares `all_local` (total input + output tokens and USD over complete counters) against `fleet_gateway` (`usage_buckets` for the same source & window — explicitly labeled a **fleet-wide comparison** unless matched producer/provider filters are configured, since local rollouts may cover a subset of machines or non-gateway providers).
     - Returns `ratio` (can exceed `100%` if local sessions bypassed the gateway — **never clamped to `100%`**, **never subtracted** to fabricate a fake remainder, and **`null`/unavailable** when the gateway denominator is missing/zero or counters are incomplete).
     - Explicitly notes the compared bases (e.g., `codex-rollout-v1` vs. `debitmetre-audit-v1`) and scope (`fleet` vs `matched_providers`).

---

## 5. D1 Data Model & Ingest Contract Extensions

### 5.1 New Migrations

#### `migrations/0008_github_activity.sql`

```sql
CREATE TABLE github_configured_owners (
  owner_login         TEXT PRIMARY KEY,           -- canonical lowercase login/org from ingest config
  owner_type          TEXT NOT NULL,              -- 'user' | 'org'
  expected_install_id INTEGER,                    -- optional pinned installation_id
  updated_at          TEXT NOT NULL
);

CREATE TABLE github_installations (
  sync_revision       INTEGER NOT NULL DEFAULT 0,
  installation_id     INTEGER PRIMARY KEY,
  owner_github_id     INTEGER NOT NULL,
  owner_login         TEXT NOT NULL,              -- canonical lowercase login/org
  owner_type          TEXT NOT NULL,              -- 'user' | 'org'
  repository_selection TEXT NOT NULL DEFAULT 'all', -- 'all' | 'selected'
  status              TEXT NOT NULL DEFAULT 'active', -- 'active' | 'suspended' | 'removed'
  suspended_at        TEXT,                       -- UTC ISO-8601 from GitHub installation object, or NULL
  last_inventory_at   TEXT,                       -- UTC ISO-8601 of last complete error-free repo inventory
  last_full_sync_at   TEXT,                       -- UTC ISO-8601 of last completed reconciliation
  last_attempt_at     TEXT,
  last_status         TEXT,                       -- 'ok' | 'error'
  last_error          TEXT,                       -- sanitized, bounded error summary
  updated_at          TEXT NOT NULL
);

CREATE TABLE github_repositories (
  sync_revision   INTEGER NOT NULL DEFAULT 0,
  repo_github_id  INTEGER PRIMARY KEY,            -- stable GitHub numeric repo ID
  installation_id INTEGER NOT NULL,
  repo_key        TEXT NOT NULL,                  -- canonical lowercase 'owner/repo' (mutable on rename)
  full_name       TEXT NOT NULL,                  -- display case 'Owner/Repo'
  owner           TEXT NOT NULL,
  name            TEXT NOT NULL,
  is_private      INTEGER NOT NULL DEFAULT 0,
  is_archived     INTEGER NOT NULL DEFAULT 0,
  is_accessible   INTEGER NOT NULL DEFAULT 1,     -- 0 when removed/deleted/revoked
  is_excluded     INTEGER NOT NULL DEFAULT 0,     -- 1 when excluded by config
  default_branch  TEXT,
  html_url        TEXT NOT NULL,
  pushed_at       TEXT,
  updated_at      TEXT NOT NULL
);

CREATE INDEX idx_gh_repos_key ON github_repositories (repo_key);
CREATE INDEX idx_gh_repos_install ON github_repositories (installation_id, is_accessible, is_excluded);

CREATE TABLE github_pull_requests (
  is_accessible       INTEGER NOT NULL DEFAULT 1,
  seen_sweep          TEXT,                       -- last sweep that observed this PR
  github_id           TEXT PRIMARY KEY,           -- stable unique GraphQL node ID
  repo_github_id      INTEGER NOT NULL,
  repo_key            TEXT NOT NULL,              -- denormalized canonical lowercase 'owner/repo'
  pr_number           INTEGER NOT NULL,
  title               TEXT NOT NULL,              -- bounded <= 256 chars
  html_url            TEXT NOT NULL,
  state               TEXT NOT NULL,              -- 'OPEN' | 'MERGED' | 'CLOSED'
  is_draft            INTEGER NOT NULL DEFAULT 0,
  author_login        TEXT,                       -- NULL if author account was deleted
  author_github_id    TEXT,                       -- nullable GraphQL/numeric author ID
  author_is_bot       INTEGER NOT NULL DEFAULT 0,
  head_ref            TEXT NOT NULL DEFAULT '',
  base_ref            TEXT NOT NULL DEFAULT '',
  head_sha            TEXT,
  additions           INTEGER,                    -- NULL if unavailable
  deletions           INTEGER,
  changed_files       INTEGER,
  mergeable           TEXT,                       -- 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' | NULL
  merge_state_status  TEXT,                       -- 'CLEAN' | 'DIRTY' | 'BLOCKED' | 'BEHIND' | 'UNSTABLE' | 'DRAFT' | 'HAS_HOOKS' | 'UNKNOWN' | NULL
  review_decision     TEXT,                       -- 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | NULL
  ci_state            TEXT,                       -- 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED' | 'NONE' | NULL
  ci_head_sha         TEXT,                       -- commit OID that ci_state applies to
  failed_checks_json  TEXT,                       -- bounded JSON array of up to 5 check names, or NULL
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  merged_at           TEXT,
  closed_at           TEXT,
  sync_revision       INTEGER NOT NULL DEFAULT 0, -- ordered revision reserved before fetch / bumped on invalidation
  synced_at           TEXT NOT NULL,

  UNIQUE (repo_github_id, pr_number)
);

CREATE INDEX idx_gh_pr_state_updated ON github_pull_requests (state, updated_at DESC);
CREATE INDEX idx_gh_pr_repo_sha ON github_pull_requests (repo_github_id, head_sha, state);
CREATE INDEX idx_gh_pr_merged ON github_pull_requests (merged_at DESC);
CREATE INDEX idx_gh_pr_created ON github_pull_requests (created_at DESC);
CREATE INDEX idx_gh_pr_updated ON github_pull_requests (updated_at DESC);

CREATE TABLE github_pending_refreshes (
  repo_github_id   INTEGER NOT NULL,
  pr_number        INTEGER NOT NULL,              -- 0 = repo-level backfill/refresh
  installation_id  INTEGER NOT NULL,
  sync_revision    INTEGER NOT NULL DEFAULT 1,    -- reserved revision; dequeue requires exact match
  reason           TEXT NOT NULL,                 -- 'webhook' | 'unknown_mergeable' | 'repo_added'
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_retry_at    TEXT NOT NULL,                 -- UTC ISO-8601
  updated_at       TEXT NOT NULL,

  PRIMARY KEY (repo_github_id, pr_number)
);

CREATE TABLE github_webhook_deliveries (
  revision     INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt      TEXT NOT NULL,                    -- nonce gating mutations in this delivery batch
  delivery_id  TEXT NOT NULL UNIQUE,
  event_name   TEXT NOT NULL,
  received_at  TEXT NOT NULL
);

CREATE TABLE sync_cursors (
  producer_id          TEXT PRIMARY KEY,          -- e.g. 'pull-github:100001'
  completed_watermark  TEXT,                      -- advances only after full error-free pass
  in_progress_json     TEXT,                      -- resumable page/window cursor state
  updated_at           TEXT NOT NULL
);
```

#### `migrations/0009_repo_usage_buckets.sql`

```sql
CREATE TABLE repo_usage_buckets (
  producer_id         TEXT NOT NULL,
  source              TEXT NOT NULL,              -- 'codex' | 'agy' | 'opencode'
  accounting_basis    TEXT NOT NULL,              -- 'codex-rollout-v1' | 'agy-transcript-v1' | 'opencode-local-v1'
  repo_key            TEXT NOT NULL,              -- canonical 'owner/repo', '<host>/<owner>/<repo>', 'alias:<slug>', '__local__', '__excluded__', or '__unattributed__'
  repo_match_kind     TEXT NOT NULL,              -- 'remote' | 'alias' | 'local_no_remote' | 'excluded' | 'unattributed'
  actor_kind          TEXT NOT NULL,              -- 'machine'
  actor_id            TEXT NOT NULL DEFAULT 'unknown',
  model               TEXT NOT NULL DEFAULT 'unknown',
  effort              TEXT NOT NULL DEFAULT '',
  bucket_start        TEXT NOT NULL,              -- UTC hour start: 'YYYY-MM-DDTHH:00:00Z'

  unit_kind           TEXT NOT NULL,              -- 'response' | 'step' | 'message' (constrained per source+basis)
  unit_count          INTEGER NOT NULL DEFAULT 0,
  coverage_gaps       INTEGER NOT NULL DEFAULT 0,

  input_tokens        INTEGER,
  input_counted       INTEGER NOT NULL DEFAULT 0,
  cached_tokens       INTEGER,
  cached_counted      INTEGER NOT NULL DEFAULT 0,
  uncached_tokens     INTEGER,
  uncached_counted    INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens  INTEGER,
  cache_write_counted INTEGER NOT NULL DEFAULT 0,
  output_tokens       INTEGER,
  output_counted      INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens    INTEGER,
  reasoning_counted   INTEGER NOT NULL DEFAULT 0,

  source_version      TEXT NOT NULL DEFAULT 'unknown',
  batch_seq           INTEGER NOT NULL DEFAULT 0,
  updated_at          TEXT NOT NULL,

  PRIMARY KEY (producer_id, source, accounting_basis, repo_key, actor_kind, actor_id, model, effort, bucket_start)
);

CREATE INDEX idx_repo_usage_time ON repo_usage_buckets (bucket_start, repo_key);
CREATE INDEX idx_repo_usage_repo_time ON repo_usage_buckets (repo_key, bucket_start);
CREATE INDEX idx_repo_usage_source_time ON repo_usage_buckets (source, bucket_start);
```

### 5.2 Unified Push Contract Extension (`POST /api/v1/ingest`)

`schema_version: 1` remains backwards-compatible by adding an optional `repo_usage_buckets` array (defaulting to `[]` when omitted):

- **Scope authorization**: Every item requires an explicit `{ "source": "<source>", "kind": "repo_usage_buckets" }` tuple in `INGEST_PRODUCERS_JSON` (`403` otherwise).
- **Strict key/kind pair validation**:
  - `repo_match_kind = 'remote'` → lowercase `owner/repo` or `<host>/<owner>/<repo>` (2 or 3 clean DNS/path segments, no whitespace, no `..`, no `://`, no drive/UNC prefixes, no query/fragment).
  - `repo_match_kind = 'alias'` → `^alias:[a-z0-9][a-z0-9._-]{0,63}$`.
  - `repo_match_kind = 'local_no_remote'` → `repo_key === '__local__'`.
  - `repo_match_kind = 'excluded'` → `repo_key === '__excluded__'`.
  - `repo_match_kind = 'unattributed'` → `repo_key === '__unattributed__'`.
  - Validated `(source, accounting_basis, unit_kind)` tuples prevent mixed-unit rows.
- **Producer-level sequence gate & replacement upsert**:
  - Mirrors `workers/ingest/src/ingest.ts` exactly: `INSERT INTO repo_usage_buckets ... SELECT ... WHERE (SELECT last_batch_seq FROM producers WHERE producer_id = ?) < ? ON CONFLICT(...) DO UPDATE ... WHERE excluded.batch_seq >= repo_usage_buckets.batch_seq`, committed atomically with `producers.last_batch_seq` in the same `DB.batch()`. Even previously absent keys are blocked on stale/duplicate `batch_seq`.
  - Counts toward existing 500-row and 512 KiB limits; supports zero-unit tombstones ignored on read/freshness queries.

---

## 6. Read APIs & Dashboard UI (`bilan-web`)

### 6.1 Read Endpoints

All endpoints stay strictly read-only (`GET`, `cache-control: no-store`), accept `?tz=` (default `Asia/Shanghai`, respecting existing whole-hour UTC boundary slicing from `packages/shared/src/time.ts`, and flagging non-whole-hour zones cleanly just like `/usage`), and hydrate via TanStack Query SSR loaders:

1. **`GET /api/v1/activity/summary?tz=Asia/Shanghai&window=today|7d|30d&repo=<optional>`**
   - **Window boundaries** (whole-hour UTC boundaries aligned to local calendar days in `tz`):
     - `today`: `[local_midnight_today, next_utc_hour)` (includes current partial hour).
     - `7d`: `[local_midnight_6_days_ago, next_utc_hour)`.
     - `30d`: `[local_midnight_29_days_ago, next_utc_hour)`.
   - **Returns**:
     - `window`, `timezone`, `range_start`, `range_end`, `generated_at`
     - `sync_coverage`: `{ complete: boolean, owners: Array<{ owner_login, owner_type, status, last_full_sync_at, last_status, last_error }> }` (kept strictly separate from PR activity timestamps!)
     - `freshness`: `{ github_latest_sync_at, github_latest_activity_at, repo_usage_latest_bucket_at }`
     - `kpis`: `{ merged_count, opened_count, closed_unmerged_count, open_now_count, attention_count, active_repo_count, merged_additions, merged_deletions, additions_complete }`
     - `attention` and `open_now_count` cover PRs opened in the window that remain open. The queue splits into `actionable[]` (priority then `updated_at DESC`) and `pending_count` / `pending[]`. Merge and closure counts use the actual merge and closure timestamps.
     - `repos[]`: Repo Report rows (full outer union of accessible GitHub repos active in the window and named `repo_usage_buckets` active in the window):
       - `repo_key`, `full_name`, `html_url` (nullable for non-GitHub/alias repos), `is_private`
       - `github`: `{ merged_count, opened_count, closed_unmerged_count, open_now_count, attention_count, merged_additions, merged_deletions, latest_activity_at } | null`
       - `usage`: `{ estimated_usd, valuation_status, missing_models, by_source: Array<{ source, accounting_basis, unit_kind, unit_count, priced_units, eligible_units, coverage_gaps, input_tokens, cached_tokens, output_tokens, is_partial, estimated_usd, top_models }> } | null`
     - `unattributed_usage`: explicit breakdown of `__local__`, `__excluded__`, and `__unattributed__` per `(source, accounting_basis, unit_kind)`
     - `reconciliation[]`: per-source `local_attribution_share` and `client_vs_gateway_comparison` (§4.3)
     - `feed[]` shows PRs created in `[range_start, range_end)`, newest first. Optional `state=open|draft|merged|closed` filters the feed and `total_count` before the 100-row limit. Open includes drafts. Period KPIs stay independent of this filter.

2. **`GET /api/v1/overview`**:
   - Adds optional lightweight `activity_today` summary (`null` when GitHub sync has never run): `{ merged_today, opened_today, attention_count, active_repos_today, coverage_complete, synced_at }`.

3. **`GET /api/v1/activity/repo-detail?tz=Asia/Shanghai&window=7d&repo=<repo_key>`** *(Slice 4 — deferred with the expandable detail drawer)*:
   - Per-repo model/effort breakdown and daily/hourly trend points.

### 6.2 UI Routes & Layout (`bilan-web`)

- **Top Navigation**: `Overview` · `Activity` · `Usage` · `Quotas` (preserving existing Grimoire/Starlight visual language).
- **Routes**:
  - `/activity` redirects to `/activity/today` (preserving `?tz=`).
  - `/activity/$window` (`today | 7d | 30d`), optional `?tz=&repo=<repo_key>`.
- **Page Sections on `/activity/$window`**:
  1. **Toolbar**: `Today / 7d / 30d` pills + active repo filter chip + timezone selector.
  2. **Sync Coverage Notice** (only shown when any configured owner is stale, errored, or incomplete).
  3. **KPI Strip**: `Merged PRs` (+ `+A / -D`), `Opened PRs`, `Needs Attention`, `Active Repos` (+ attributed API-equiv USD when available).
  4. **New PRs** with repository and state filters. Optional repository groups follow the newest PR in each group.
  5. **Needs Attention Queue** for open PRs created during the window, collapsed by default.
     - Shows repo + `#num`, title (GitHub link), head branch, priority badges (`Conflict`, `CI failed: <check>`, `Changes requested`, `Ready to merge`), diff stats, relative age, plus collapsible `Pending & Drafts (N)`.
  6. **Repo Report Table**:
     - Sortable table combining PR output and per-source AI usage (`Est. API Value`, Codex / AGY / OpenCode pills with units & partial badges). Clicking a row filters the feed by `?repo=<repo_key>`.
     - **Coverage & Unattributed** footer directly underneath showing `local_attribution_share`, `client_vs_gateway_comparison`, and `__local__` / `__excluded__` / `__unattributed__`.
- **Overview (`/`) Integration**:
  - Compact `Today's Activity` card linking to `/activity/today` when GitHub data exists; collapses cleanly when unconfigured.
- **Storybook Coverage (paired with every UI slice, not deferred)**:
  - Each UI slice ships desktop + mobile synthetic Storybook stories (`octocat/demo-app`, `acme/worker-api`, `acme/cli-tool`) covering active, empty, partial/stale coverage, needs-attention alerts, and cross-basis reconciliation states.

---

## 7. Evolution Path: Phase 2 (Branch/PR Attribution) & Phase 3 (Gateway Correlation)

1. **Phase 2 — Request-Time Branch → PR Attribution**:
   - Capture the active git branch **at turn/step time** (e.g., reading `<gitdir>/HEAD` in `agy_statusline.py` or a Codex turn hook), never relying solely on `session_meta.git.branch`.
   - Store in a separate `branch_usage_buckets` table (retaining `repo_usage_buckets` untouched), matching `(repo_key, git_branch)` to `github_pull_requests.(repo_key, head_ref)` only when `git_branch != default_branch`, `bucket_start` overlaps `[pr.created_at - 24h, pr.merged_at ?? pr.closed_at ?? now]`, and exactly one PR matches (flagging multi-PR branch reuse as `ambiguous`).
2. **Phase 3 — Exact Gateway-Side Attribution (Requires Separate Upstream Authority)**:
   - If upstream `debitmetre` / `orihsus` later accept an optional non-secret client header, gateway audit records could emit exact repo buckets on the authoritative gateway basis.

---

## 8. Security & Privacy Checklist

- **Public repository hygiene**: All code, migrations, tests, docs, and Storybook fixtures use synthetic placeholders (`demo-user`, `acme-org`, `octocat/demo-app`, `acme/worker-api`, `win-laptop`). Zero real usernames, private org/repo names, PR titles, or tokens committed.
- **Two-Worker isolation**:
  - `bilan-ingest` holds `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_SYNC_CONFIG_JSON`, and `INGEST_PRODUCERS_JSON`; exposes zero read/UI routes.
  - `POST /api/v1/webhooks/github` verifies bounded raw-body `X-Hub-Signature-256` with constant-time HMAC-SHA256 before JSON parsing, enforces `allowed_owners` / `installation_id` allowlist (`403`), and enforces `include_private` / `exclude_repos` on every write and read path.
  - `bilan-web` keeps `workers_dev = false`, `preview_urls = false`, zero write routes, and zero GitHub/ingest secrets; served strictly behind Cloudflare Access.
- **Data minimization & revocation**:
  - GitHub sync stores PR metadata only (zero PR bodies, patches, diffs, comments, or code).
  - Revoked/suspended/removed installations or excluded repos are immediately hidden on read and purged during reconciliation.
  - Repo shippers normalize paths locally; raw OS paths, `file://`, UNC paths, credentials, and invalid `key`/`kind` pairs are rejected locally and by `bilan-ingest`.
  - `producers.last_error` and `github_installations.last_error` remain sanitized and bounded.

---

## 9. Phased Behavior Implementation Plan (TDD Slices)

Each slice delivers an independently usable vertical behavior verified through public entry points with `oxfmt`, `oxlint` (`@cloudflare/oxlint-config`), TypeScript `strict`, Vitest (`@cloudflare/vitest-pool-workers`), Python `unittest`, and paired Storybook stories:

| Slice | Observable Behavior Delivered | Key Verification / Acceptance Criteria |
| :--- | :--- | :--- |
| **Slice 1a: GitHub App Push + Resumable Multi-Owner Sync + Minimal `/activity` PR Feed** | `0008_github_activity.sql`; `POST /api/v1/webhooks/github` (raw HMAC, atomic delivery receipt + `sync_revision` reservation + enqueue/invalidation, lifecycle/revocation, 1-PR GraphQL hydration, conditional revision write & dequeue); resumable 30m reconciliation Cron (configured-owner seeding, paginated installations with `suspended_at`, full `GET /installation/repositories` inventory + config re-application, fair per-owner cursors, >900 window split stopping at 1s, >50 stale-node drain); `GET /api/v1/activity/summary` (KPIs + deduplicated PR Feed + `sync_coverage`); minimal `/activity/$window` route + Storybook stories. | Worker tests cover invalid HMAC (`401`), unauthorized owner/install (`403`), noisy event ignore (`202`), **delayed Cron A finishing after Webhook B** (cannot overwrite B or dequeue B's pending refresh), **missed removal on a closed private repo**, **partial inventory failure** (must not hide accessible repos), configured-but-never-installed owner flagged incomplete, >1,000 split / 1s fallback, >50 stale drain, partial GraphQL error non-closure, `NULL` diff/author preservation, and zero GitHub credentials in `bilan-web`. |
| **Slice 1b: Strict Needs Attention Queue, GitHub Repo Table & Overview Strip** | Strict `ready_to_merge` & `pending`/reruns invalidation (including late green after force push), Needs Attention queue (no false "All clear" on incomplete/stale sync), GitHub Repo rollup table with repo feed filter, Overview `Today's Activity` strip, and paired Storybook stories. | Tests verify `APPROVED` + `BLOCKED`/`UNKNOWN`/`PENDING` is **not** `ready_to_merge`, `check_suite.requested` invalidates stale green, fork/empty `check_suite.pull_requests` resolves by `(repo_github_id, head_sha)`, and stale owner sync suppresses "All clear". |
| **Slice 2: `repo_usage_buckets` Ingest + `codex_repo.py` + Repo Attribution UI** | `0009_repo_usage_buckets.sql`; `POST /api/v1/ingest` `repo_usage_buckets` extension (scoped auth, strict key/kind validation, producer `batch_seq` gate on all rows); `shippers/git_repo.py` (worktrees, `ssh.github.com:443`, `alias:` namespace, host allowlist, path rejection); `shippers/codex_repo.py` (cumulative multi-file hourly totals, tombstones, `--backfill`, counter-anomaly guards); Repo Report Codex USD + split `local_attribution_share` and `client_vs_gateway_comparison` (`debitmetre-audit-v1`) + Storybook stories. | Shipper `unittest` covers two files contributing to the same hour (10 + 20 = 30 across incremental & retry), mid-session `turn_context.cwd` switch overriding session remote, deleted worktree → `__unattributed__`, repeated/missing/decreasing/jumped counters, and path/credential rejection; Worker tests verify scope isolation (`403`), replay safety, per-basis `priced_units`/`eligible_units`, and non-clamped >100% gateway comparison. |
| **Slice 3: AGY Repo Attribution (`agy_statusline.py` + `agy.py`)** | Capture `cwd -> repo_timeline.json` before `email` gating in `agy_statusline.py`; emit cumulative `repo_usage_buckets` (`agy-transcript-v1`) in `agy.py` with explicit cutover handling; render multi-source (Codex + AGY) Repo Report without mixing incompatible units/bases + Storybook stories. | Shipper `unittest` verifies pre-email capture, zero network I/O, worktree resolution, cutover boundary vs `__unattributed__`, and multi-envelope batch boundaries; Worker & UI tests verify Codex (`response`) and AGY (`step`) stay split while rolling up USD honestly. |
| **Slice 4 (Optional Follow-up): OpenCode Go Local Shipper & Repo Detail Drawer** | `shippers/opencode_repo.py` reading local `opencode.db` (`opencode-local-v1`) + `GET /api/v1/activity/repo-detail` + expandable repo model/trend drawer + Storybook stories. | Shipper `unittest` against synthetic SQLite `opencode.db`; UI tests & `build-storybook` pass. |
