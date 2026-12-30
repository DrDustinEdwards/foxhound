import { and, asc, eq, isNull, notLike } from "drizzle-orm";
import { chunked, inList } from "@dustinedwards/site-runtime/d1";
import { logEvent } from "@dustinedwards/site-runtime/log";
import type Stripe from "stripe";

import { getDb, stripeConnections, webhookEvents } from "~/db";
import { DAY_MS, DEMO_ACCOUNT_ID_PREFIX } from "~/lib/constants";
import { canReachConnection, reachConnection } from "~/lib/stripe/connection-client";
import {
  activeStripeAccountWhere,
  connectionCredentialColumns,
} from "~/lib/stripe/connections.server";

import { paidCents } from "./events";
import { amountKey, openOneTimeAmounts } from "./one-time-lookups";
import { processConnectedWebhook } from "./process";

// THE MISSED-EVENT SWEEP. Stripe retries a failed webhook delivery for three days and then drops
// it, and its own advice is to list recent events and process the ones you never handled
// (docs.stripe.com/webhooks/process-undelivered-events). It lists every event rather than
// delivery_success=false: read with the merchant's own token, that filter is not documented to
// cover Foxhound's Connect endpoint, and webhook_events is the record of what we actually handled,
// so "not handled for an account here" is the test that cannot be wrong.

const MISSED_EVENT_LOOKBACK_DAYS = 4;
/** Events kept from each of an account's listings per run; past it the account is reported, not hidden. Per listing,
 *  not per account, so a full earlier listing cannot crowd out the successful payments, which are listed last. */
const MISSED_EVENT_LIST_LIMIT_PER_LISTING = 500;
/** Unclaimed events processed per run across all accounts, a subrequest budget. */
const MISSED_EVENT_PROCESS_LIMIT = 200;
/** Stripe's limit on `types` in one events listing. */
const STRIPE_EVENT_TYPES_PER_LIST = 20;

/** The events that open a failed payment or a dispute: each one is a row an install shows. */
const OPENING_EVENT_TYPES = [
  "invoice.payment_failed",
  "payment_intent.payment_failed",
  "charge.dispute.created",
  "radar.early_fraud_warning.created",
];

/** Every other event type classifyStripeEvent (events.ts) acts on, so the listing does not page through the rest. Keep in step with its switch. */
const FOLLOWING_EVENT_TYPES = [
  "invoice.payment_succeeded",
  "charge.refunded",
  "charge.dispute.closed",
  "charge.dispute.updated",
  "charge.dispute.funds_withdrawn",
  "charge.dispute.funds_reinstated",
  "customer.subscription.deleted",
  "checkout.session.completed",
  "customer.updated",
  "customer.deleted",
  "customer.subscription.updated",
  "payment_method.automatically_updated",
  "invoice.marked_uncollectible",
  "invoice.voided",
  "account.updated",
  "account.application.deauthorized",
  "apps.install.deleted",
  "radar.early_fraud_warning.updated",
  "invoice.upcoming",
  "customer.subscription.trial_will_end",
  "payment_intent.canceled",
];

/** Listed LAST and alone. Every payment on the account sends one, and only those that could settle a failed one-time
 *  payment are kept (replayConnectionEvents), which needs every failure listed before the first of these is read. */
const PAYMENT_SUCCEEDED = "payment_intent.succeeded";

interface MissedEventSweepResult {
  accounts: number;
  listed: number;
  replayed: number;
  applied: number;
  failed: number;
  /** Accounts with a listing that hit MISSED_EVENT_LIST_LIMIT_PER_LISTING. */
  overLimit: number;
  accountErrors: number;
  /** True when the run-wide processing cap stopped the sweep early. */
  truncated: boolean;
}

/** Live connections it can reach, demo excluded: the same set the webhook route resolves. The one the sweep read
 *  longest ago comes first (never read, first of all), so the run cap falls on a different connection each day. */
async function querySweepConnections(env: Env) {
  const rows = await getDb(env)
    .select({
      id: stripeConnections.id,
      accountId: stripeConnections.accountId,
      ...connectionCredentialColumns,
    })
    .from(stripeConnections)
    .where(
      and(
        isNull(stripeConnections.disconnectedAt),
        notLike(stripeConnections.accountId, `${DEMO_ACCOUNT_ID_PREFIX}%`),
      ),
    )
    .orderBy(asc(stripeConnections.missedEventsSweptAt));
  return rows.filter(canReachConnection);
}

/** The ids in `ids` that Foxhound handled for `accountId`. Another account's claim does not count: a Stripe account
 *  linked again to a new Foxhound account, the earlier one removed, is owed its history, though the earlier account
 *  handled it. A claim with no account is an event that reached Foxhound while no connection could take it
 *  (processConnectedWebhook): seen, never handled, so still owed. */
async function handledEventIds(env: Env, accountId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await getDb(env)
    .select({ id: webhookEvents.stripeEventId })
    .from(webhookEvents)
    .where(and(inList(webhookEvents.stripeEventId, ids), eq(webhookEvents.accountId, accountId)));
  return new Set(rows.map((r) => r.id));
}

/** Drops the no-account claims on `ids`: the replay's own claim, the one that carries the account, takes their place. */
async function releaseUnroutedClaims(env: Env, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await getDb(env)
    .delete(webhookEvents)
    .where(and(inList(webhookEvents.stripeEventId, ids), isNull(webhookEvents.accountId)));
}

type SweepConnection = Awaited<ReturnType<typeof querySweepConnections>>[number];

interface ConnectionReplay {
  listed: number;
  replayed: number;
  applied: number;
  failed: number;
  overLimit: boolean;
  truncated: boolean;
  /** A failed payment or dispute, or an event about one, is still to be replayed. */
  more: boolean;
}

/** At most `limit` of `events`: the opening events, then the events about the same object (a later payment, a
 *  dispute update) and the kept successful payments, then the rest, each tier newest first. `more` says one of the
 *  first two kinds was left out. Exported for its test. */
export function pickForReplay(
  events: Stripe.Event[],
  limit: number,
): { picked: Stripe.Event[]; more: boolean } {
  const opens = (e: Stripe.Event) => OPENING_EVENT_TYPES.includes(e.type);
  const objectId = (e: Stripe.Event) => (e.data.object as { id?: string }).id;
  const opened = new Set(events.filter(opens).map(objectId));
  // The object itself, or the payment, invoice or charge it names: a refund's object is the charge, which names
  // the failed payment it undoes.
  const about = (e: Stripe.Event) => {
    const o = e.data.object as unknown as Record<string, unknown>;
    return [o.id, o.payment_intent, o.invoice, o.charge].map((v) =>
      typeof v === "string" ? v : (v as { id?: string } | null | undefined)?.id,
    );
  };
  const tier = (e: Stripe.Event) => {
    if (opens(e)) return 0;
    return e.type === PAYMENT_SUCCEEDED || about(e).some((id) => opened.has(id)) ? 1 : 2;
  };
  const ranked = [...events].sort((x, y) => tier(x) - tier(y) || y.created - x.created);
  return {
    picked: ranked.slice(0, limit),
    more: ranked.length > limit && tier(ranked[limit]) < 2,
  };
}

/** One connection's unhandled events since `since`, replayed oldest first, at most `limit` of them. Throws when the
 *  connection cannot be read; the callers count that and say nothing more, because the error can carry token detail. */
async function replayConnectionEvents(
  env: Env,
  conn: SweepConnection,
  since: number,
  limit: number,
): Promise<ConnectionReplay> {
  const out: ConnectionReplay = {
    listed: 0,
    replayed: 0,
    applied: 0,
    failed: 0,
    overLimit: false,
    truncated: false,
    more: false,
  };
  const stripe = await reachConnection(env, conn);
  const unhandled: Stripe.Event[] = [];
  let page: Stripe.Event[] = [];
  const flush = async () => {
    const handled = await handledEventIds(
      env,
      conn.accountId,
      page.map((e) => e.id),
    );
    for (const e of page) if (!handled.has(e.id)) unhandled.push(e);
    page = [];
  };
  // The amounts a successful payment would have to match to settle a failed one-time payment: those already held,
  // and those of the failures this listing finds.
  const owedAmounts = await openOneTimeAmounts(env, conn.accountId);
  // The opening events first and alone, so a busy account's renewals cannot fill their listing. Stripe takes at most
  // 20 types per listing.
  const listings: string[][] = [
    OPENING_EVENT_TYPES,
    ...chunked(FOLLOWING_EVENT_TYPES, STRIPE_EVENT_TYPES_PER_LIST),
    [PAYMENT_SUCCEEDED],
  ];
  for (const types of listings) {
    const opening = types === OPENING_EVENT_TYPES;
    const before = unhandled.length;
    let kept = 0;
    // Only what the processor acts on, so noise events cannot fill the cap first.
    for await (const event of stripe.events.list({ created: { gte: since }, types, limit: 100 })) {
      const paymentIntent = event.data.object as Stripe.PaymentIntent;
      if (event.type === "payment_intent.payment_failed") {
        owedAmounts.add(amountKey(paymentIntent.amount, paymentIntent.currency));
      }
      // A successful payment of an amount nobody owes settles nothing: not listed, not replayed, not counted.
      if (
        event.type === PAYMENT_SUCCEEDED &&
        !owedAmounts.has(amountKey(paidCents(paymentIntent), paymentIntent.currency))
      ) {
        continue;
      }
      // An opening event already handled does not count, so a next read reaches the ones this read could not.
      const counted = opening ? unhandled.length - before : kept;
      if (counted >= MISSED_EVENT_LIST_LIMIT_PER_LISTING) {
        out.overLimit = true;
        out.more ||= opening;
        break;
      }
      kept += 1;
      out.listed += 1;
      page.push(event);
      if (page.length === 100) await flush();
    }
    await flush();
  }

  // Past the cap, keep what makes a payment or dispute show: the failures and disputes, then the events that settle
  // those, then the rest, newest first in each. A busy account's renewals and customer updates cannot crowd out the
  // failures an install has to show. Then replay in the order they happened. The account is set because an event
  // read with the merchant's own token need not carry it, and processConnectedWebhook routes on it.
  const { picked, more } = pickForReplay(unhandled, limit);
  const replayable = picked.sort((x, y) => x.created - y.created);
  out.more ||= more;
  out.truncated = unhandled.length > limit;
  await releaseUnroutedClaims(
    env,
    replayable.map((e) => e.id),
  );
  for (const event of replayable) {
    out.replayed += 1;
    const outcome = await processConnectedWebhook(
      env,
      { ...event, account: conn.stripeUserId },
      new Date(),
    );
    if (outcome.status === "applied") out.applied += 1;
    if (outcome.status === "error") out.failed += 1;
  }
  return out;
}

export async function sweepMissedStripeEvents(
  env: Env,
  now: Date,
): Promise<MissedEventSweepResult> {
  const result: MissedEventSweepResult = {
    accounts: 0,
    listed: 0,
    replayed: 0,
    applied: 0,
    failed: 0,
    overLimit: 0,
    accountErrors: 0,
    truncated: false,
  };
  const since = Math.floor((now.getTime() - MISSED_EVENT_LOOKBACK_DAYS * DAY_MS) / 1000);

  for (const conn of await querySweepConnections(env)) {
    if (result.replayed >= MISSED_EVENT_PROCESS_LIMIT) {
      result.truncated = true;
      break;
    }
    result.accounts += 1;
    const stamp = () =>
      getDb(env)
        .update(stripeConnections)
        .set({ missedEventsSweptAt: now })
        .where(eq(stripeConnections.id, conn.id));
    try {
      const r = await replayConnectionEvents(
        env,
        conn,
        since,
        MISSED_EVENT_PROCESS_LIMIT - result.replayed,
      );
      result.listed += r.listed;
      result.replayed += r.replayed;
      result.applied += r.applied;
      result.failed += r.failed;
      if (r.overLimit) result.overLimit += 1;
      if (r.truncated) result.truncated = true;
      await stamp();
    } catch {
      // Counts only: an error here can carry Stripe or token detail.
      result.accountErrors += 1;
      // Stamped though Stripe could not be read, so a connection that keeps failing goes to the back of the line like
      // any other and cannot hold the front of every run. A stamp that fails too is left for the next run.
      await stamp().catch(() => {});
    }
  }
  return result;
}

/** How far back a newly linked account is read. Stripe keeps events for 30 days (docs.stripe.com/api/events). */
const BACKFILL_LOOKBACK_DAYS = 30;

/** What one read of an account's history came to: all of it read, some still to read, or Stripe could not be read. */
export type HistoryRead = "done" | "more" | "failed";

/**
 * A just-linked Stripe account's recent history, read until done: the failed payments and disputes of the last 30 days,
 * as the events Stripe recorded for them, replayed through the same processor live events use. Without it an
 * install shows nothing until the next payment fails, because events before the install never reach Foxhound.
 * One read replays at most MISSED_EVENT_PROCESS_LIMIT events; /setup reads again while there are more, and
 * history_read_at records that there are none.
 * Never throws: a failed read leaves the account as it was, and the daily sweep covers its last four days.
 */
export async function readHistory(
  env: Env,
  stripeUserId: string,
  livemode: boolean,
  now: Date,
): Promise<HistoryRead> {
  try {
    const conn = (await querySweepConnections(env)).find(
      (c) => c.stripeUserId === stripeUserId && c.livemode === livemode,
    );
    if (!conn) return "failed";
    const since = Math.floor((now.getTime() - BACKFILL_LOOKBACK_DAYS * DAY_MS) / 1000);
    const read = () => replayConnectionEvents(env, conn, since, MISSED_EVENT_PROCESS_LIMIT);
    let { more, failed } = await read();
    // An event that failed is still unclaimed, so a second read tries it again: a write that failed for a moment loses
    // nothing, and one that never works does not hold up the rest.
    if (failed > 0) ({ more, failed } = await read());
    if (failed > 0) logEvent("history_events_failed", { failed }, { level: "error" });
    if (more) return "more";
    await getDb(env)
      .update(stripeConnections)
      .set({ historyReadAt: now })
      .where(activeStripeAccountWhere(stripeUserId, livemode));
    return "done";
  } catch {
    // No detail: the sweep is the safety net, and an error here can carry a token.
    return "failed";
  }
}

export function describeMissedEventSweep(r: MissedEventSweepResult): string {
  const notes = [
    r.failed > 0 ? `${r.failed} failed` : "",
    r.accountErrors > 0 ? `${r.accountErrors} account(s) errored` : "",
    r.overLimit > 0 ? `${r.overLimit} account(s) over the listing cap` : "",
    r.truncated ? "TRUNCATED at the run cap" : "",
  ].filter(Boolean);
  const tail = notes.length > 0 ? `, ${notes.join(", ")}` : "";
  return `${r.accounts} accounts, ${r.listed} events listed, ${r.replayed} replayed, ${r.applied} applied${tail}`;
}
