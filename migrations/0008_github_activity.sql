CREATE TABLE github_configured_owners (
  owner_login TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL,
  expected_install_id INTEGER,
  updated_at TEXT NOT NULL
);

CREATE TABLE github_installations (
  sync_revision INTEGER NOT NULL DEFAULT 0,
  installation_id INTEGER PRIMARY KEY,
  owner_github_id INTEGER NOT NULL,
  owner_login TEXT NOT NULL,
  owner_type TEXT NOT NULL,
  repository_selection TEXT NOT NULL DEFAULT 'all',
  status TEXT NOT NULL DEFAULT 'active',
  suspended_at TEXT,
  last_inventory_at TEXT,
  last_full_sync_at TEXT,
  last_attempt_at TEXT,
  last_status TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE github_repositories (
  sync_revision INTEGER NOT NULL DEFAULT 0,
  repo_github_id INTEGER PRIMARY KEY,
  installation_id INTEGER NOT NULL,
  repo_key TEXT NOT NULL,
  full_name TEXT NOT NULL,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  is_private INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  is_accessible INTEGER NOT NULL DEFAULT 1,
  is_excluded INTEGER NOT NULL DEFAULT 0,
  default_branch TEXT,
  html_url TEXT NOT NULL,
  pushed_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_gh_repos_key ON github_repositories (repo_key);
CREATE INDEX idx_gh_repos_install ON github_repositories (installation_id, is_accessible, is_excluded);

CREATE TABLE github_pull_requests (
  is_accessible INTEGER NOT NULL DEFAULT 1,
  seen_sweep TEXT,
  github_id TEXT PRIMARY KEY,
  repo_github_id INTEGER NOT NULL,
  repo_key TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  title TEXT NOT NULL,
  html_url TEXT NOT NULL,
  state TEXT NOT NULL,
  is_draft INTEGER NOT NULL DEFAULT 0,
  author_login TEXT,
  author_github_id TEXT,
  author_is_bot INTEGER NOT NULL DEFAULT 0,
  head_ref TEXT NOT NULL DEFAULT '',
  base_ref TEXT NOT NULL DEFAULT '',
  head_sha TEXT,
  additions INTEGER,
  deletions INTEGER,
  changed_files INTEGER,
  mergeable TEXT,
  merge_state_status TEXT,
  review_decision TEXT,
  ci_state TEXT,
  ci_head_sha TEXT,
  failed_checks_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  merged_at TEXT,
  closed_at TEXT,
  sync_revision INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT NOT NULL,

  UNIQUE (repo_github_id, pr_number)
);

CREATE INDEX idx_gh_pr_state_updated ON github_pull_requests (state, updated_at DESC);
CREATE INDEX idx_gh_pr_repo_sha ON github_pull_requests (repo_github_id, head_sha, state);
CREATE INDEX idx_gh_pr_merged ON github_pull_requests (merged_at DESC);
CREATE INDEX idx_gh_pr_created ON github_pull_requests (created_at DESC);
CREATE INDEX idx_gh_pr_updated ON github_pull_requests (updated_at DESC);

CREATE TABLE github_pending_refreshes (
  repo_github_id INTEGER NOT NULL,
  pr_number INTEGER NOT NULL,
  installation_id INTEGER NOT NULL,
  sync_revision INTEGER NOT NULL DEFAULT 1,
  reason TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,

  PRIMARY KEY (repo_github_id, pr_number)
);

CREATE TABLE github_webhook_deliveries (
  revision INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt TEXT NOT NULL,
  delivery_id TEXT NOT NULL UNIQUE,
  event_name TEXT NOT NULL,
  received_at TEXT NOT NULL
);

CREATE TABLE sync_cursors (
  producer_id TEXT PRIMARY KEY,
  completed_watermark TEXT,
  in_progress_json TEXT,
  updated_at TEXT NOT NULL
);
