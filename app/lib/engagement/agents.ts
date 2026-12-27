// Click integrity guard. A click sets clicked_at, which becomes the billable "email_engaged" attribution (20%
// of recovered money), so a fetch by anything that is not a person is a fabricated billable event. robots.txt
// cannot enforce this (user-triggered fetchers ignore it). No challenge or fingerprinting: a real customer's
// redirect is byte-identical either way.

/**
 * Lowercase UA substrings that never write an engagement signal: named fetchers, plus generic tokens no
 * browser UA contains. Deliberately not derived from robots.txt's allowed bots (marketing, not billing); a
 * test asserts this list is a superset.
 */
export const AUTOMATED_AGENT_TOKENS: readonly string[] = [
  "gptbot",
  "chatgpt-user",
  "oai-searchbot",
  "claudebot",
  "claude-user",
  "claude-searchbot",
  "anthropic-ai",
  "perplexitybot",
  "perplexity-user",
  "google-extended",
  "googlebot",
  "bingbot",
  "ccbot",
  "bytespider",
  "applebot",
  "duckduckbot",
  "bot",
  "crawler",
  "spider",
  "headlesschrome",
  "curl/",
  "wget/",
  "python-requests",
  "node-fetch",
  "go-http-client",
  "okhttp",
  "libwww-perl",
];

/** Headers sent when fetching speculatively rather than because a person asked. */
const PREFETCH_HEADERS: readonly [string, string][] = [
  ["sec-purpose", "prefetch"],
  ["purpose", "prefetch"],
  ["x-moz", "prefetch"],
  ["x-purpose", "preview"],
];

/** A named reason, so a merchant asking why an engagement is missing gets an answer. */
type AutomatedReason = "bot_user_agent" | "prefetch" | "no_user_agent" | "not_a_get";

export type EngagementSource = { automated: false } | { automated: true; reason: AutomatedReason };

/**
 * Whether a request may write an engagement signal. HEAD is not a click (previews and scanners issue it). A
 * missing user agent fails closed for a click (a false click bills a merchant; a missed one only loses a
 * bill) but not for an open, which is never billed and is fetched by image proxies.
 */
export function classifyEngagementRequest(
  request: Request,
  kind: "click" | "open",
): EngagementSource {
  if (request.method !== "GET") return { automated: true, reason: "not_a_get" };

  for (const [header, value] of PREFETCH_HEADERS) {
    const present = request.headers.get(header);
    if (present && present.toLowerCase().includes(value)) {
      return { automated: true, reason: "prefetch" };
    }
  }

  const ua = request.headers.get("user-agent");
  if (!ua || !ua.trim()) {
    return kind === "click" ? { automated: true, reason: "no_user_agent" } : { automated: false };
  }
  if (isAutomatedUserAgent(ua)) return { automated: true, reason: "bot_user_agent" };

  return { automated: false };
}

export function isAutomatedUserAgent(userAgent: string): boolean {
  const ua = userAgent.toLowerCase();
  return AUTOMATED_AGENT_TOKENS.some((token) => ua.includes(token));
}

/** What a recorder reports back. A skip is data, not an error: the redirect still happens. */
export type EngagementRecordResult =
  | { recorded: true }
  | { recorded: false; reason: AutomatedReason | "unknown_step" };
