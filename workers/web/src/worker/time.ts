export const DAY_MS = 86_400_000;

export function parseTimestamp(value: string | null): number | null {
  if (value === null) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

export function ageSeconds(nowMs: number, timestamp: string | null): number | null {
  const parsed = parseTimestamp(timestamp);
  if (parsed === null) {
    return null;
  }
  return Math.max(0, Math.round((nowMs - parsed) / 1000));
}
