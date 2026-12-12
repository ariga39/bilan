export interface Env {
  GITHUB_WEBHOOK_SECRET?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_SYNC_CONFIG_JSON?: string;
  DB: D1Database;
  OPENROUTER_API_KEY?: string;
  DEEPSEEK_API_KEY?: string;
  INGEST_PRODUCERS_JSON?: string;
}
