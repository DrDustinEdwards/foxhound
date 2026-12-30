// The one redactor. A bearer key is meant to be pasted into a third-party agent, so customer names and addresses
// do not leave Foxhound: tools return the customer id and a masked email. Purchase history and generated text are
// kept off the wire by the tool that would return them. `defineToolRegistry` wraps every executor in
// `redactToolResult`, so a tool cannot forget it.

/** `drop` is null; `mask-email` keeps the first character and the domain, for correlation. */
type RedactionRule = "drop" | "mask-email";

/** `customerPhone` has no column yet, so a helper that starts returning one is redacted from day one. A merchant's
 *  own notificationEmail and senderName come through: their settings, read by their own key. */
const REDACTED_CUSTOMER_FIELDS: Readonly<Record<string, RedactionRule>> = {
  customerName: "drop",
  customerEmail: "mask-email",
  customerPhone: "drop",
  customerIp: "drop",
  billingAddress: "drop",
  // A merchant's free text on a payment, which can name its customer.
  notes: "drop",
};

/** A Map, because a plain object lookup walks the prototype chain (`constructor` would be nulled). */
const RULES = new Map<string, RedactionRule>(Object.entries(REDACTED_CUSTOMER_FIELDS));

/** A malformed address is fully redacted, so no raw value escapes. */
export function maskEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1) return "***";
  return `${email[0]}***${email.slice(at)}`;
}

/** The walk is over untyped data, so a non-string in an email field is fully masked. */
function maskUnknownEmail(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return "***";
  return maskEmail(value);
}

/** Rebuilds the result at any depth. `seen` maps originals to copies, so a cycle never fails open. */
export function redactToolResult(
  value: unknown,
  seen: WeakMap<object, unknown> = new WeakMap(),
): unknown {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return value;

  const node = value as object;
  if (seen.has(node)) return seen.get(node);

  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(node, out);
    for (const item of value) out.push(redactToolResult(item, seen));
    return out;
  }

  const out: Record<string, unknown> = {};
  seen.set(node, out);
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const rule = RULES.get(key);
    if (rule !== undefined) {
      // Null rather than deleted, so "redacted" is not read as "forgot". Never walked: no nested raw value survives.
      out[key] = rule === "mask-email" ? maskUnknownEmail(item) : null;
      continue;
    }
    out[key] = redactToolResult(item, seen);
  }
  return out;
}

/** Deliberately loose, down to a domain with no dot: a false match masks too much, a miss would leak. */
const EMAIL_IN_TEXT = /[^\s@'"<>(),;:]+@[^\s@'"<>(),;:]+/g;

/** For error text, which the field walk never sees and which can echo the agent's input. Names cannot be found in
 *  free text, so ./server.ts never sends an unexpected error's text. */
export function maskEmailsInText(text: string): string {
  return text.replace(EMAIL_IN_TEXT, (match) => maskEmail(match) ?? "***");
}
