CREATE TABLE IF NOT EXISTS github_excluded_repos (
  repo_key TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('config_excluded', 'revoked')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (repo_key, reason)
);
