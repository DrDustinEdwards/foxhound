// The events a connected tool can listen to. Triggers write them (drizzle/migrations/0121_integrations.sql), and
// cron/dispute-reminders.ts the due_soon one, so a name here with neither never fires
// (test/integrations-events.test.ts fires each one).

export const EVENT_LABELS = {
  "payment.failed": "Payment failed",
  "payment.email_sent": "Recovery email sent",
  "payment.recovered": "Payment recovered",
  "payment.unrecovered": "Payment not recovered",
  "payment.stopped": "Recovery stopped",
  "dispute.opened": "Dispute opened",
  "dispute.due_soon": "Dispute response due soon",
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

/** A payment's recovery moved on. Only a Slack channel gets it, to redraw the message it has for that payment, so it is
 *  never offered as a choice. */
export const PROGRESS = "payment.progress";

/** The type of a stored event, or null for one this version does not know. */
export const readStoredType = (type: string): EventType | typeof PROGRESS | null =>
  type === PROGRESS ? PROGRESS : isEventType(type) ? type : null;

/** The events a kind of tool can be told of. A recovery email is a step on a Slack message's line, not a message. */
export const offeredEvents = (kind: string): EventType[] =>
  kind === "slack" ? EVENT_TYPES.filter((type) => type !== "payment.email_sent") : EVENT_TYPES;

/** The known, distinct event types in a list from a form or an API body, in EVENT_TYPES order. */
export function readEventTypes(values: unknown, kind = "webhook"): EventType[] {
  const given = new Set(Array.isArray(values) ? values : []);
  return offeredEvents(kind).filter((type) => given.has(type));
}

/** What is stored for a tool that chose these. */
export const listensTo = (kind: string, chosen: EventType[]): string[] =>
  kind === "slack" ? [...chosen, PROGRESS] : chosen;
