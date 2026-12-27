// failed_payments.plan_name, named in customer emails and on the card page. The words are the merchant's own, so
// they are data: escaped in HTML, and handed to a model only as untrusted text.

import type Stripe from "stripe";

const PURCHASE_MAX_LENGTH = 120;

/** Stripe's invoice line wording: "1 × Gold Plan (at $9.99 / month)". */
const STRIPE_LINE = /^(\d+)\s*[×x]\s+(.+?)(?:\s+\(at [^()]*\))?$/u;

// oxlint-disable-next-line no-control-regex -- removing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]+/g;

/** One line, no invisible characters, no long dash (no email may carry one), bounded. */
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

/** A quantity above one is part of what was bought. */
function lineName(description: string | null | undefined): string | null {
  const text = tidy(description);
  const parts = text ? STRIPE_LINE.exec(text) : null;
  if (!parts) return text;
  return parts[1] === "1" ? parts[2] : `${parts[1]} × ${parts[2]}`;
}

/**
 * The subscription's description (Stripe defines it as customer-facing), else the lines. Null when Stripe holds
 * no name.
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

/** A proration is what a plan change cost, not what was bought. */
function isProration(line: Stripe.InvoiceLineItem): boolean {
  const details = line.parent?.subscription_item_details ?? line.parent?.invoice_item_details;
  return details?.proration === true;
}

/** An event's subscription is never expanded, so it falls back to the lines. */
export function invoicePurchase(invoice: Stripe.Invoice): string | null {
  const subscription = invoice.parent?.subscription_details?.subscription;
  const lines = (invoice.lines?.data ?? []).filter((line) => !isProration(line));
  return purchaseName({
    subscriptionDescription: typeof subscription === "object" ? subscription?.description : null,
    lines: lines.map((line) => line.description),
  });
}
