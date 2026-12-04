interface UsageAccountItem {
  source: string;
  account?: string | null | undefined;
}

/**
 * AGY usage recorded before attribution returns under `account = null` so the
 * API can keep its totals. The dashboard surface hides that anonymous group;
 * real AGY accounts, including usage-only ones, still render.
 */
function isVisibleUsageAccount(item: UsageAccountItem): boolean {
  return !(item.source === "agy" && (item.account === null || item.account === undefined));
}

export function visibleUsageAccounts<T extends UsageAccountItem>(
  items: ReadonlyArray<T>,
): Array<T> {
  return items.filter(isVisibleUsageAccount);
}
