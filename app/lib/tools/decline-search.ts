// The page URL uses hyphens where the API code uses underscores; either form, or words of the display name, match.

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

/** Each query word must start a word in the haystack. A one-character query narrows nothing. */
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

/** The underscore code, if the query is that code in either punctuation. */
export function exactDeclineCode(query: string, codes: readonly string[]): string | null {
  const raw = query.trim().toLowerCase();
  if (!raw) return null;
  const folded = raw.replace(/-/g, "_").replace(/\s+/g, "_");
  return (
    codes.find((code) => code === raw || code === folded || code.replaceAll("_", "-") === raw) ??
    null
  );
}
