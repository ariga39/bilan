import {
  anonymizeUsageAccounts,
  buildDashboardAccountLabels,
  dashboardQuotaSubjects,
} from "@bilan/shared";
import type { QuotaSubject } from "@bilan/shared";
import { createDb, quotaObservations, usageBuckets } from "@bilan/shared/db";
import type { D1Database } from "@cloudflare/workers-types";
import { and, eq, gt, ne, notInArray, or } from "drizzle-orm";

export async function dashboardAccountLabels(db: D1Database) {
  const database = createDb(db);
  const unattributed = ["default", "unattributed"];
  const results = await database
    .select({ source: quotaObservations.source, account: quotaObservations.account })
    .from(quotaObservations)
    .where(
      or(
        ne(quotaObservations.source, "codex"),
        notInArray(quotaObservations.account, unattributed),
      ),
    )
    .union(
      database
        .select({ source: usageBuckets.source, account: usageBuckets.account })
        .from(usageBuckets)
        .where(
          and(
            gt(usageBuckets.unitCount, 0),
            or(
              eq(usageBuckets.source, "agy"),
              and(eq(usageBuckets.source, "codex"), notInArray(usageBuckets.account, unattributed)),
            ),
          ),
        ),
    );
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
