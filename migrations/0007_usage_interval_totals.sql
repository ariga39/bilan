CREATE TABLE usage_interval_totals (
  producer_id         TEXT NOT NULL,
  source              TEXT NOT NULL,
  account             TEXT NOT NULL,
  model               TEXT NOT NULL,
  unit_kind           TEXT NOT NULL,
  accounting_basis    TEXT NOT NULL,

  interval_start      TEXT NOT NULL,
  interval_end        TEXT NOT NULL,
  bucket_start        TEXT NOT NULL,
  priceable_flag      INTEGER NOT NULL,

  unit_count          INTEGER NOT NULL DEFAULT 0,
  coverage_gaps       INTEGER NOT NULL DEFAULT 0,
  input_tokens        INTEGER,
  input_counted       INTEGER NOT NULL DEFAULT 0,
  cached_tokens       INTEGER,
  cached_counted      INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens  INTEGER,
  cache_write_counted INTEGER NOT NULL DEFAULT 0,
  output_tokens       INTEGER,
  output_counted      INTEGER NOT NULL DEFAULT 0,

  source_version      TEXT NOT NULL DEFAULT 'unknown',
  batch_seq           INTEGER NOT NULL DEFAULT 0,
  updated_at          TEXT NOT NULL,

  PRIMARY KEY (
    producer_id, source, account, model, unit_kind, accounting_basis,
    interval_start, interval_end, bucket_start, priceable_flag
  )
);

CREATE INDEX idx_usage_interval_totals_lookup
  ON usage_interval_totals (source, account, interval_start, interval_end, bucket_start);
