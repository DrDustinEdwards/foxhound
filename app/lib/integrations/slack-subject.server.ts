import { and, count, desc, eq, gte, isNotNull, sum } from "drizzle-orm";

import { accountEvents, eventDeliveries, failedPayments, type Db } from "~/db";
import { MINUTE_MS } from "~/lib/constants";
import { formatAmounts, groupSumByCurrency } from "~/lib/money/totals";
import { openPath } from "~/lib/nav/open-path";

import { PROGRESS } from "./events";
import type { OutboundEvent } from "./payload.server";
import { paymentProgress } from "./payment-progress.server";
import { headed, slackMessage, type SlackMessage } from "./slack-message";
import type { Integration } from "./store.server";

/** The Slack message an event becomes, and the one it redraws. */
export interface ForSlack {
  message: SlackMessage;
  ref: string | null;
  /** One message for many payments, kept on their deliveries as BURST and its ts. This is what the channel's webhook
   *  says instead, once: it cannot redraw a count. */
  burst?: SlackMessage;
}

/** When many payments fail at once, the first few have messages and the rest share one, so an outage does not bury the
 *  channel. One of the rest gets its own message if it is recovered. */
const BURST_WINDOW_MS = 10 * MINUTE_MS;
const BURST_AFTER = 5;
const BURST = "burst:";
/** The ref of a message the channel's webhook wrote, which can never be redrawn. */
export const BY_WEBHOOK = "webhook";
export const burstRef = (ref: string | null) => ref && `${BURST}${ref}`;

async function inBurst(
  db: Db,
  tool: Integration,
  event: OutboundEvent,
  origin: string,
): Promise<ForSlack | null> {
  const recent = await db
    .select({ ref: eventDeliveries.messageRef })
    .from(accountEvents)
    .innerJoin(eventDeliveries, eq(eventDeliveries.eventId, accountEvents.id))
    .where(
      and(
        eq(accountEvents.accountId, tool.accountId),
        eq(accountEvents.type, event.type),
        gte(accountEvents.occurredAt, new Date(event.occurredAt.getTime() - BURST_WINDOW_MS)),
        eq(eventDeliveries.integrationId, tool.id),
        isNotNull(eventDeliveries.messageRef),
      ),
    )
    .orderBy(desc(accountEvents.occurredAt));
  const last = recent.find(({ ref }) => ref!.startsWith(BURST))?.ref ?? null;
  if (!last && recent.length < BURST_AFTER) return null;
  const { amount, currency } = event.data as unknown as { amount: number; currency: string };
  // All of the message's payments, however long ago the first of them failed.
  const before = last
    ? await db
        .select({
          payments: count(),
          cents: sum(failedPayments.amountCents).mapWith(Number),
          currency: failedPayments.currency,
        })
        .from(eventDeliveries)
        .innerJoin(accountEvents, eq(accountEvents.id, eventDeliveries.eventId))
        .innerJoin(failedPayments, eq(failedPayments.id, accountEvents.subjectId))
        .where(
          and(eq(eventDeliveries.integrationId, tool.id), eq(eventDeliveries.messageRef, last)),
        )
        .groupBy(failedPayments.currency)
    : [];
  const payments = before.reduce((all, each) => all + each.payments, 1);
  const title = `${payments} more ${payments === 1 ? "payment" : "payments"} failed`;
  const total = formatAmounts(groupSumByCurrency([...before, { cents: amount, currency }]));
  const url = `${origin}${openPath(tool.accountId, "/recovery")}`;
  return {
    message: { text: `${title}: ${total}`, blocks: [headed(title, total, url)] },
    ref: last && last.slice(BURST.length),
    burst: {
      text: "Many payments are failing",
      blocks: [headed("Many payments are failing", "Foxhound has the full list.", url)],
    },
  };
}

/** Null for a step of a payment that has no message to redraw, and for all but the recovery of one told in a burst. */
export async function forSlack(
  db: Db,
  tool: Integration,
  event: OutboundEvent,
  subjectId: string,
  origin: string,
): Promise<ForSlack | null> {
  const refs = await db
    .select({ ref: eventDeliveries.messageRef })
    .from(accountEvents)
    .innerJoin(eventDeliveries, eq(eventDeliveries.eventId, accountEvents.id))
    .where(
      and(
        eq(accountEvents.subjectId, subjectId),
        eq(eventDeliveries.integrationId, tool.id),
        isNotNull(eventDeliveries.messageRef),
      ),
    )
    .orderBy(desc(accountEvents.occurredAt));
  const inOne = refs.some((each) => each.ref!.startsWith(BURST));
  const ref =
    refs.find((each) => each.ref !== BY_WEBHOOK && !each.ref!.startsWith(BURST))?.ref ?? null;
  if (!ref && event.type !== "payment.recovered" && (event.type === PROGRESS || inOne)) return null;
  if (event.type === "payment.failed" && !ref) {
    const shared = await inBurst(db, tool, event, origin);
    if (shared) return shared;
  }
  const progress = event.type.startsWith("payment.")
    ? await paymentProgress(db, tool.accountId, origin, subjectId)
    : null;
  return { message: slackMessage(event, progress), ref };
}
