CREATE TABLE IF NOT EXISTS github_excluded_repos (
  repo_key TEXT PRIMARY KEY,
  reason TEXT NOT NULL CHECK (reason IN ('config_excluded', 'revoked')),
  updated_at TEXT NOT NULL
);
