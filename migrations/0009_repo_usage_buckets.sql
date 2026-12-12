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
