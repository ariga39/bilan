CREATE INDEX IF NOT EXISTS idx_quota_obs_source_status_time
  ON quota_observations (source, status, sampled_at);

CREATE INDEX IF NOT EXISTS idx_quota_obs_source_account
  ON quota_observations (source, account);

CREATE INDEX IF NOT EXISTS idx_usage_buckets_source_account
  ON usage_buckets (source, account);
