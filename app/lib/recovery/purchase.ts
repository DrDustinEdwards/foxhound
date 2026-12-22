// What a failed payment was for (failed_payments.plan_name), read from Stripe at intake and named in the customer's
// emails and on the card page. Pure. The words are the merchant's own, so they are data: escaped in HTML, and handed
// to a model only as untrusted text.

import type Stripe from "stripe";

/** Long enough for a real product name, short enough for one line of an email. */
const PURCHASE_MAX_LENGTH = 120;

/** Stripe's own wording for a subscription's invoice line: "1 × Gold Plan (at $9.99 / month)". */
const STRIPE_LINE = /^(\d+)\s*[×x]\s+(.+?)(?:\s+\(at [^()]*\))?$/u;

// oxlint-disable-next-line no-control-regex -- removing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]+/g;

/** One name as it is shown: one line, no invisible characters, no long dash (no email may carry one), bounded. */
function tidy(raw: string | null | undefined): string | null {
  const text = (raw ?? "")
    .replace(CONTROL, " ")
    .replace(/\s*[\u2013\u2014]\s*/g, " - ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= PURCHASE_MAX_LENGTH) return text || null;
  return `${Array.from(text)
    .slice(0, PURCHASE_MAX_LENGTH - 3)
    .join("")
    .trimEnd()}...`;
}

/** A line's name without Stripe's quantity and price around it. A quantity above one is part of what was bought. */
function lineName(description: string | null | undefined): string | null {
  const text = tidy(description);
  const parts = text ? STRIPE_LINE.exec(text) : null;
  if (!parts) return text;
  return parts[1] === "1" ? parts[2] : `${parts[1]} × ${parts[2]}`;
}

/**
 * The name of what was bought: the subscription's own description, which Stripe defines as text for the customer, else
 * the invoice's or checkout's lines. Null when Stripe holds no name, and the email then names the amount alone.
 */
export function purchaseName(input: {
  subscriptionDescription?: string | null;
  lines?: readonly (string | null | undefined)[];
}): string | null {
  const own = tidy(input.subscriptionDescription);
  if (own) return own;
  const names = [...new Set((input.lines ?? []).map(lineName).filter((n) => n !== null))];
  if (names.length <= 1) return names[0] ?? null;
  return `${names[0]} and ${names.length - 1} more`;
}

/** A price change part way through a period: not what the customer bought, but what a change to it cost. */
function isProration(line: Stripe.InvoiceLineItem): boolean {
  const details = line.parent?.subscription_item_details ?? line.parent?.invoice_item_details;
  return details?.proration === true;
}

/** What an invoice was for: its subscription's description when that is expanded on it (an event's never is), else its
 *  own lines. */
export function invoicePurchase(invoice: Stripe.Invoice): string | null {
  const subscription = invoice.parent?.subscription_details?.subscription;
  const lines = (invoice.lines?.data ?? []).filter((line) => !isProration(line));
  return purchaseName({
    subscriptionDescription: typeof subscription === "object" ? subscription?.description : null,
    lines: lines.map((line) => line.description),
  });
}
