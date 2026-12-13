// Search text for the decline-code index. The API code uses underscores. The page URL uses
// hyphens. A query in either form, or a phrase from the display name, matches the same card.

export function declineSearchHaystack(parts: {
  code: string;
  displayName: string;
  category: string;
}): string {
  const code = parts.code.toLowerCase();
  return [
    code,
    code.replaceAll("_", "-"),
    code.replaceAll("_", " "),
    parts.displayName.toLowerCase(),
    parts.category.toLowerCase(),
  ].join(" ");
}

function queryWords(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 2);
}

/** True when every card should stay, or when each query word matches a whole word in the haystack. One character matches nothing by narrowing: it shows every card. */
export function declineQueryMatches(haystack: string, query: string): boolean {
  const words = queryWords(query);
  if (words.length === 0) return true;
  const hay = haystack
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.every((word) => hay.some((token) => token === word || token.startsWith(word)));
}

export function declineSearchStatus(query: string, shown: number, total: number): string {
  if (queryWords(query).length === 0) return `Showing all ${total} codes.`;
  if (shown === 0) return "No decline code matches that.";
  if (shown === 1) return "Showing 1 code.";
  return `Showing ${shown} codes.`;
}

/** The underscore code, if the query is exactly that code in either punctuation. */
export function exactDeclineCode(query: string, codes: readonly string[]): string | null {
  const raw = query.trim().toLowerCase();
  if (!raw) return null;
  const folded = raw.replace(/-/g, "_").replace(/\s+/g, "_");
  return (
    codes.find((code) => code === raw || code === folded || code.replaceAll("_", "-") === raw) ??
    null
  );
}
