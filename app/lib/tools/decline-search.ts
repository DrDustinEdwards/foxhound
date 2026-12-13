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

/** True when every card should stay, or when the query matches this card's haystack. */
export function declineQueryMatches(haystack: string, query: string): boolean {
  const raw = query.trim().toLowerCase();
  if (!raw) return true;
  const forms = [
    raw,
    raw.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim(),
    raw.replace(/[_-]+/g, ""),
    raw.replace(/-/g, "_"),
    raw.replace(/_/g, "-"),
  ];
  if (forms.some((form) => form.length > 0 && haystack.includes(form))) return true;
  const words = raw.replace(/[_-]+/g, " ").split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((word) => haystack.includes(word));
}

export function declineSearchStatus(query: string, shown: number, total: number): string {
  if (!query.trim()) return `Showing all ${total} codes.`;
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
