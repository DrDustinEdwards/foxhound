// Search text for the decline-code index. Underscores, hyphens, and spaces are the same query,
// so insufficient_funds and insufficient-funds find one page. The page address stays hyphenated.

export function squashDeclineQuery(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

export function declineSearchBlob(
  code: string,
  displayName: string,
  categoryLabel: string,
): string {
  const underscored = code.toLowerCase();
  return [
    displayName.toLowerCase(),
    underscored,
    underscored.replaceAll("_", "-"),
    underscored.replaceAll("_", " "),
    categoryLabel.toLowerCase(),
  ].join(" ");
}

export function declineQueryMatches(blob: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return true;
  if (blob.includes(q)) return true;
  const squashed = squashDeclineQuery(q);
  if (squashed.length === 0) return true;
  return blob.replace(/[\s_-]+/g, "").includes(squashed);
}

export interface DeclineSearchItem {
  code: string;
  displayName: string;
  categoryLabel: string;
  href: string;
}

export function matchingDeclineItems<T extends DeclineSearchItem>(
  items: readonly T[],
  query: string,
): T[] {
  return items.filter((item) =>
    declineQueryMatches(declineSearchBlob(item.code, item.displayName, item.categoryLabel), query),
  );
}

/**
 * Where Enter should go. An exact code or display name wins. Otherwise a single remaining
 * match is enough. Several matches stay on the list.
 */
export function declineJumpHref(
  matches: readonly DeclineSearchItem[],
  query: string,
): string | null {
  const q = squashDeclineQuery(query);
  if (q.length === 0 || matches.length === 0) return null;
  const exact = matches.filter(
    (item) => squashDeclineQuery(item.code) === q || squashDeclineQuery(item.displayName) === q,
  );
  if (exact.length === 1) return exact[0].href;
  if (matches.length === 1) return matches[0].href;
  return null;
}
