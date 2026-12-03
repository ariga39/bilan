import {
  anonymizeUsageAccounts,
  buildDashboardAccountLabels,
  dashboardQuotaSubjects,
} from "@bilan/shared";
import type { QuotaSubject } from "@bilan/shared";
import type { D1Database } from "@cloudflare/workers-types";

export async function dashboardAccountLabels(db: D1Database) {
  const { results } = await db
    .prepare(
      `SELECT source, account FROM quota_observations
       WHERE source <> 'codex' OR account NOT IN ('default', 'unattributed')
       UNION SELECT source, account FROM usage_buckets
       WHERE unit_count > 0 AND (source = 'agy' OR
         (source = 'codex' AND account NOT IN ('default', 'unattributed')))`,
    )
    .all<{ source: string; account: string }>();
  results.sort((a, b) => a.source.localeCompare(b.source) || a.account.localeCompare(b.account));
  return buildDashboardAccountLabels(results);
}

export function publicCodexQuotaHashes(
  subjects: Array<QuotaSubject>,
  now: Date,
  labels: ReadonlyMap<string, string>,
): Array<QuotaSubject> {
  return subjects.flatMap((subject) =>
    subject.source === "codex" && /^[0-9a-f]{64}$/u.test(subject.account)
      ? dashboardQuotaSubjects([subject], now, labels)
      : [subject],
  );
}

export function publicCodexUsageAccounts<
  T extends { source: string; account?: string | null | undefined },
>(rows: Array<T>, labels: ReadonlyMap<string, string>): Array<T> {
  const projected = anonymizeUsageAccounts(rows, labels);
  return rows.map((row, index) =>
    row.source === "codex" ? (projected[index] ?? { ...row, account: null }) : row,
  );
}

export function publicQuotaSeries<
  T extends { source: string; account: string; bucket_id: string; slot: string },
>(rows: ReadonlyArray<T>, labels: ReadonlyMap<string, string>): Array<T> {
  return anonymizeUsageAccounts(rows, labels).map((row, index) => {
    const raw = rows[index]?.account;
    const scrub = (value: string) => (raw ? value.replaceAll(raw, () => row.account) : value);
    return { ...row, bucket_id: scrub(row.bucket_id), slot: scrub(row.slot) };
  });
}
