import type { QuotaAttempt, QuotaObservation, QuotaSubject } from "./index";
import type { SubscriptionPluginLookup } from "./registry";

const FUTURE_CLOCK_TOLERANCE_MS = 5 * 60_000;
const noPlugins: SubscriptionPluginLookup = () => undefined;

type ObservationLike = Pick<QuotaObservation, "sampled_at" | "time_anomaly">;

function trustworthyObservationMs(subject: QuotaSubject, nowMs: number): number | null {
  const candidates: Array<ObservationLike> = [];
  if (subject.latest_attempt !== null) {
    candidates.push(subject.latest_attempt);
  }
  if (subject.latest_valid !== null) {
    candidates.push(subject.latest_valid);
  }

  let latest: number | null = null;
  for (const observation of candidates) {
    if (observation.time_anomaly !== null) {
      continue;
    }
    const parsed = Date.parse(observation.sampled_at);
    if (!Number.isFinite(parsed) || parsed > nowMs + FUTURE_CLOCK_TOLERANCE_MS) {
      continue;
    }
    latest = latest === null ? parsed : Math.max(latest, parsed);
  }
  return latest;
}

/**
 * The display rule applies only to OpenCode Go key subjects. A failed or empty
 * non-anomalous attempt counts as a recent observation, but a future-anomalous
 * timestamp never extends visibility.
 */
export function isQuotaSubjectVisible(
  subject: QuotaSubject,
  now: Date,
  lookup: SubscriptionPluginLookup = noPlugins,
): boolean {
  const visibility = lookup(subject.source)?.quota.visibility;
  if (visibility?.kind !== "active-window") {
    return true;
  }
  const observedAt = trustworthyObservationMs(subject, now.getTime());
  if (observedAt === null) {
    return false;
  }
  return now.getTime() - observedAt < visibility.maxAgeMs;
}

export function filterVisibleQuotaSubjects(
  subjects: ReadonlyArray<QuotaSubject>,
  now: Date,
  lookup: SubscriptionPluginLookup = noPlugins,
): Array<QuotaSubject> {
  return subjects.filter((subject) => isQuotaSubjectVisible(subject, now, lookup));
}

function withoutFingerprint(value: string, fingerprint: string, label: string): string {
  return fingerprint.length === 0 ? value : value.split(fingerprint).join(label);
}

function publicErrorSummary(
  summary: string | null,
  fingerprint: string,
  label: string,
): string | null {
  return summary === null ? null : withoutFingerprint(summary, fingerprint, label);
}

function publicAttempt(attempt: QuotaAttempt, fingerprint: string, label: string): QuotaAttempt {
  return {
    ...attempt,
    sample_id: withoutFingerprint(attempt.sample_id, fingerprint, label),
    observer_machine: withoutFingerprint(attempt.observer_machine, fingerprint, label),
    error_summary: publicErrorSummary(attempt.error_summary, fingerprint, label),
  };
}

function publicAccountPrefix(source: string, lookup: SubscriptionPluginLookup): string {
  return lookup(source)?.accountPrefix ?? source;
}

function accountKey(source: string, account: string): string {
  return `${source}\u0000${account}`;
}

function publicQuotaSubject(
  subject: QuotaSubject,
  label: string,
  stripWindowLabel: boolean,
): QuotaSubject {
  return {
    source: subject.source,
    account: label,
    latest_valid:
      subject.latest_valid === null
        ? null
        : {
            ...subject.latest_valid,
            sample_id: withoutFingerprint(subject.latest_valid.sample_id, subject.account, label),
            error_summary: publicErrorSummary(
              subject.latest_valid.error_summary,
              subject.account,
              label,
            ),
            observer_machine: withoutFingerprint(
              subject.latest_valid.observer_machine,
              subject.account,
              label,
            ),
            windows: subject.latest_valid.windows.map((window) => ({
              ...window,
              bucket_id: withoutFingerprint(window.bucket_id, subject.account, label),
              // Upstream OpenCode key aliases are not a verified public label,
              // so they never reach the dashboard surface.
              label:
                stripWindowLabel || window.label === null
                  ? null
                  : withoutFingerprint(window.label, subject.account, label),
              slot: withoutFingerprint(window.slot, subject.account, label),
            })),
          },
    latest_attempt:
      subject.latest_attempt === null
        ? null
        : publicAttempt(subject.latest_attempt, subject.account, label),
    anomalies: subject.anomalies.map((anomaly) => publicAttempt(anomaly, subject.account, label)),
  };
}

/**
 * Builds deterministic anonymous labels (`Go#1`, `ChatGPT#1`, `Google#1`, …)
 * for `(source, account)` pairs before visibility filtering, so aged-out keys
 * keep their numbers and usage views match quota cards.
 */
export function buildDashboardAccountLabels(
  subjects: ReadonlyArray<Pick<QuotaSubject, "source" | "account">>,
  lookup: SubscriptionPluginLookup = noPlugins,
): Map<string, string> {
  const counts = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const subject of subjects) {
    const key = accountKey(subject.source, subject.account);
    if (labels.has(key)) {
      continue;
    }
    const next = (counts.get(subject.source) ?? 0) + 1;
    counts.set(subject.source, next);
    labels.set(key, `${publicAccountPrefix(subject.source, lookup)}#${next}`);
  }
  return labels;
}

/**
 * The public dashboard projection for quota subjects.
 *
 * Every account identifier is exposed only as an anonymous per-source label
 * (`Go#N`, `ChatGPT#N`, `Google#N`). Numbering runs over the full subject list
 * before the OpenCode freshness filter, so an aged-out legacy key still holds
 * its number instead of renumbering visible keys. Raw account hashes and key
 * fingerprints are also scrubbed from sample, bucket, and error strings.
 */
export function dashboardQuotaSubjects(
  subjects: ReadonlyArray<QuotaSubject>,
  now: Date,
  lookup: SubscriptionPluginLookup = noPlugins,
  labels: ReadonlyMap<string, string> = buildDashboardAccountLabels(subjects, lookup),
): Array<QuotaSubject> {
  const accounts = anonymizeUsageAccounts(
    subjects.map((subject) => ({ source: subject.source, account: subject.account, subject })),
    labels,
    lookup,
  );
  const projected = accounts.map(({ subject, account }) =>
    publicQuotaSubject(subject, account, lookup(subject.source)?.quota.stripWindowLabel ?? false),
  );
  return filterVisibleQuotaSubjects(projected, now, lookup);
}

/**
 * Projects raw `account` identifiers on usage rows or series to anonymous
 * per-source labels (`Google#1`, `ChatGPT#1`, `Go#1`, …), reusing any labels
 * already assigned by `buildDashboardAccountLabels`.
 */
export function anonymizeUsageAccounts<
  T extends { source: string; account?: string | null | undefined },
>(
  items: ReadonlyArray<T>,
  knownLabels?: ReadonlyMap<string, string>,
  lookup: SubscriptionPluginLookup = noPlugins,
): Array<T> {
  const labels = new Map<string, string>(knownLabels);
  const counts = new Map<string, number>();
  for (const [key] of labels) {
    const source = key.slice(0, key.indexOf("\u0000"));
    counts.set(source, (counts.get(source) ?? 0) + 1);
  }
  const missing: Array<{ source: string; account: string }> = [];
  const seen = new Set<string>(labels.keys());
  for (const item of items) {
    if (!item.account) {
      continue;
    }
    const key = accountKey(item.source, item.account);
    if (!seen.has(key)) {
      seen.add(key);
      missing.push({ source: item.source, account: item.account });
    }
  }
  missing.sort(
    (left, right) =>
      left.source.localeCompare(right.source) || left.account.localeCompare(right.account),
  );
  for (const entry of missing) {
    const next = (counts.get(entry.source) ?? 0) + 1;
    counts.set(entry.source, next);
    labels.set(
      accountKey(entry.source, entry.account),
      `${publicAccountPrefix(entry.source, lookup)}#${next}`,
    );
  }
  return items.map((item) => {
    if (!item.account) {
      return item;
    }
    const label = labels.get(accountKey(item.source, item.account));
    return label ? { ...item, account: label } : item;
  });
}
