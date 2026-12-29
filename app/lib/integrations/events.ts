// The events a connected tool can listen to. The triggers in drizzle/migrations/0121_integrations.sql write them, so a
// name here with no trigger never fires (test/integrations-events.test.ts fires each one).

export const EVENT_LABELS = {
  "payment.failed": "Payment failed",
  "payment.email_sent": "Recovery email sent",
  "payment.recovered": "Payment recovered",
  "payment.unrecovered": "Payment not recovered",
  "payment.stopped": "Recovery stopped",
  "dispute.opened": "Dispute opened",
  "dispute.submitted": "Dispute response submitted",
  "dispute.won": "Dispute won",
  "dispute.lost": "Dispute lost",
  "card.expiring": "Card expiring",
  "customer.won_back": "Customer won back",
} as const;

export type EventType = keyof typeof EVENT_LABELS;

export const EVENT_TYPES = Object.keys(EVENT_LABELS) as EventType[];

export const isEventType = (value: unknown): value is EventType =>
  typeof value === "string" && Object.hasOwn(EVENT_LABELS, value);

/** The known, distinct event types in a list from a form or an API body, in EVENT_TYPES order. */
export function readEventTypes(values: unknown): EventType[] {
  const given = new Set(Array.isArray(values) ? values : []);
  return EVENT_TYPES.filter((type) => given.has(type));
}
