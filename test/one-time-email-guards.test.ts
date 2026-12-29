import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  ACCOUNT_ID,
  CONNECTION_ID,
  type Db,
  NOW,
  NOW_S,
  failed,
  harness,
  paidLater,
  payments,
  piEvent,
  pis,
  processConnectedWebhook,
  recoveries,
  schema,
  seed,
  steps,
} from "./helpers/one-time";
import {
  HOUR_MS,
  RECOVERY_TICK_LIMIT,
  SEND_MAX_ATTEMPTS,
  SEND_RETRY_BACKOFF_MINUTES,
} from "~/lib/constants";
import { stepTookEffect } from "~/lib/recovery/step-state";
import { heldReason } from "~/lib/recovery/held-reason.server";
import { FailedPaymentStatusPill } from "~/components/failed-payment-status-pill";

// Who a failed one-time payment's emails go to, and when they stop: the limits at intake (the recipient is whatever
// the payer typed), the read of Stripe before each email, and the merchant's switch.

const { holdUnowedEmail } = await import("~/lib/cron/email-guard");
const { queryDueRecoverySteps, toEmailContext } = await import("~/lib/cron/due-steps");
const { flipExhaustedSequences, runRecoveryTick } = await import("~/lib/cron/recovery-tick");
const { executeEmailStep } = await import("~/lib/engine/execute-step");
const { ONE_TIME_SEQUENCES_PER_ACCOUNT_PER_HOUR } = await import("~/lib/webhooks/one-time-caps");

describe("who is never emailed about a failed one-time payment", () => {
  const notEmailed = async (db: Db, id: string) => {
    const [row] = await payments(db).where(eq(schema.failedPayments.stripeInvoiceId, id));
    const results = (await steps(db))
      .filter((s) => s.failedPaymentId === row.id)
      .map((s) => s.result);
    return { status: row.status, results: [...new Set(results)] };
  };

  it("an attempt Stripe blocked, or a decline that reads as fraud: recorded with the reason, no email planned", async () => {
    const db = await seed();
    pis.pi_blocked = { status: "requires_payment_method", blocked: true };
    await failed("pi_blocked", { receipt_email: "victim@example.com" });
    expect(await notEmailed(db, "pi_blocked")).toEqual({
      status: "failed_unrecovered",
      results: ["email_skipped_blocked"],
    });
    pis.pi_stolen = { status: "requires_payment_method", declined: "stolen_card" };
    await failed("pi_stolen", {
      receipt_email: "victim2@example.com",
      last_payment_error: { decline_code: "stolen_card" },
    });
    expect(await notEmailed(db, "pi_stolen")).toEqual({
      status: "failed_unrecovered",
      results: ["email_skipped_fraud_decline"],
    });
    expect((await steps(db)).some((s) => s.result === null)).toBe(false);
  });

  it("the merchant's Foxhound bill is overdue: recorded with the reason, no email planned", async () => {
    const db = await seed();
    const sent = new Date(NOW.getTime() - 8 * 24 * HOUR_MS);
    await db.insert(schema.billingInvoices).values({
      accountId: ACCOUNT_ID,
      currency: "usd",
      periodStart: sent,
      periodEnd: sent,
      status: "finalized",
      stripeInvoiceId: "in_fee",
      idempotencyKey: "k",
      createdAt: sent,
      finalizedAt: sent,
    });
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    expect(await notEmailed(db, "pi_1")).toEqual({
      status: "failed_unrecovered",
      results: ["email_skipped_bill_overdue"],
    });
  });

  it("a recipient already being emailed about another one-time payment: this one waits its turn, with no steps", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    pis.pi_2 = { status: "requires_payment_method", amount: 3100 };
    pis.pi_3 = { status: "requires_payment_method", amount: 4200 };
    await failed("pi_1", { receipt_email: "victim@example.com" });
    await failed("pi_2", { receipt_email: " Victim@Example.com", amount: 3100 });
    expect(await notEmailed(db, "pi_1")).toEqual({ status: "active", results: [null] });
    expect(await notEmailed(db, "pi_2")).toEqual({ status: "waiting", results: [] });
    // Behind a payment already waiting, too, even once nobody is being emailed.
    await db
      .update(schema.failedPayments)
      .set({ status: "cancelled" })
      .where(eq(schema.failedPayments.stripeInvoiceId, "pi_1"));
    await failed("pi_3", { receipt_email: "victim@example.com", amount: 4200 });
    expect(await notEmailed(db, "pi_3")).toEqual({ status: "waiting", results: [] });
  });

  it("is shown as waiting or not emailed, with the reason, never as a failed payment", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    pis.pi_2 = { status: "requires_payment_method", amount: 3100 };
    pis.pi_guest = { status: "requires_payment_method", amount: 4200 };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    await failed("pi_2", { receipt_email: "buyer@example.com", amount: 3100 });
    await failed("pi_guest", { amount: 4200 });
    const allSteps = await steps(db);
    const shown = (await payments(db)).map((row) => {
      const reason = heldReason(
        row,
        allSteps.filter((s) => s.failedPaymentId === row.id),
        false,
      );
      const pill = renderToStaticMarkup(
        createElement(FailedPaymentStatusPill, { status: row.status, held: Boolean(reason) }),
      );
      return { id: row.stripeInvoiceId, reason, pill: pill.replace(/<[^>]+>/g, "") };
    });
    expect(shown.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "pi_1", reason: null, pill: "Active" },
      {
        id: "pi_2",
        reason: "Waiting: Foxhound is emailing this customer about another payment first",
        pill: "Waiting",
      },
      {
        id: "pi_guest",
        reason: "Not emailed: the payment has no email address",
        pill: "Not emailed",
      },
    ]);
  });

  it("a recipient already sent two one-time payment emails in the last day", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "victim@example.com" });
    // The first payment's recovery ended after two of its emails went out.
    await db.update(schema.failedPayments).set({ status: "cancelled" });
    const sent = { executedAt: new Date(NOW.getTime() - HOUR_MS), result: "email_sent" };
    await db.update(schema.recoverySteps).set(sent).where(eq(schema.recoverySteps.stepNumber, 1));
    pis.pi_2 = { status: "requires_payment_method", amount: 3100 };
    await failed("pi_2", { receipt_email: "victim@example.com", amount: 3100 });
    expect((await notEmailed(db, "pi_2")).status).toBe("active");
    await db.update(schema.failedPayments).set({ status: "cancelled" });
    await db.update(schema.recoverySteps).set(sent).where(eq(schema.recoverySteps.stepNumber, 1));
    pis.pi_3 = { status: "requires_payment_method", amount: 4200 };
    await failed("pi_3", { receipt_email: "victim@example.com", amount: 4200 });
    expect(await notEmailed(db, "pi_3")).toEqual({
      status: "failed_unrecovered",
      results: ["email_skipped_recipient_limit"],
    });
  });

  // The history read when an account is linked takes in failures dated days back; they start sequences now.
  it.each([
    ["as they arrive", undefined],
    ["counting failures read days late", Math.floor(NOW.getTime() / 1000) - 2 * 86_400],
  ])(
    "anyone, once the account has started its hour's worth of sequences, %s",
    async (_when, at) => {
      const db = await seed();
      // A burst well past the limit: a sequence that was refused is not one that started, so every failure after
      // the limit is refused, however many arrive.
      const burst = ONE_TIME_SEQUENCES_PER_ACCOUNT_PER_HOUR + 5;
      for (let i = 0; i < burst; i += 1) {
        pis[`pi_${i}`] = { status: "requires_payment_method" };
        await failed(`pi_${i}`, { receipt_email: `buyer${i}@example.com` }, at);
      }
      const rows = await payments(db);
      expect(rows.filter((r) => r.status === "active")).toHaveLength(
        ONE_TIME_SEQUENCES_PER_ACCOUNT_PER_HOUR,
      );
      for (let i = ONE_TIME_SEQUENCES_PER_ACCOUNT_PER_HOUR; i < burst; i += 1) {
        expect(await notEmailed(db, `pi_${i}`), `pi_${i}`).toEqual({
          status: "failed_unrecovered",
          results: ["email_skipped_account_limit"],
        });
      }
    },
  );
});

describe("a payment waiting its turn behind another of the same customer", () => {
  const later = new Date(NOW.getTime() + 3 * HOUR_MS);
  /** One recovery tick at `at`, with nothing else in the way. */
  const tickAt = async (at: Date) => {
    vi.useFakeTimers({ now: at, toFake: ["Date"] });
    try {
      return await runRecoveryTick({} as Env, {
        runEmail: async () => ({}),
        holdEmail: async () => false,
        checkGuards: async () => ({ tickEnabled: true, accountEligible: true }),
      });
    } finally {
      vi.useRealTimers();
    }
  };
  const row = async (db: Db, id: string) => {
    const [fp] = await payments(db).where(eq(schema.failedPayments.stripeInvoiceId, id));
    const own = (await steps(db)).filter((s) => s.failedPaymentId === fp.id);
    return { status: fp.status, steps: own };
  };
  const twoFailures = async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    pis.pi_2 = { status: "requires_payment_method", amount: 3100 };
    pis.pi_3 = { status: "requires_payment_method", amount: 4200 };
    const s = Math.floor(NOW.getTime() / 1000);
    await failed("pi_1", { receipt_email: "buyer@example.com" }, s - 120);
    await failed("pi_2", { receipt_email: "buyer@example.com", amount: 3100 }, s - 60);
    await failed("pi_3", { receipt_email: "buyer@example.com", amount: 4200 }, s);
    return db;
  };

  it("starts, oldest first, once the first is recovered, its first email an hour from then", async () => {
    const db = await twoFailures();
    expect((await row(db, "pi_2")).status).toBe("waiting");
    await tickAt(later);
    expect((await row(db, "pi_2")).status).toBe("waiting");
    pis.pi_1.status = "succeeded";
    await paidLater("pi_1");
    expect((await row(db, "pi_1")).status).toBe("recovered");
    const result = await tickAt(later);
    expect(result.message).toContain("1 waiting started");
    const started = await row(db, "pi_2");
    expect(started.status).toBe("active");
    expect(started.steps).toHaveLength(3);
    expect(Math.min(...started.steps.map((s) => s.scheduledAt.getTime()))).toBe(
      later.getTime() + HOUR_MS,
    );
    expect(await row(db, "pi_3")).toEqual({ status: "waiting", steps: [] });
  });

  it("starts once the first has run out of steps", async () => {
    const db = await twoFailures();
    // Every email of the first went out days ago.
    await db
      .update(schema.recoverySteps)
      .set({ executedAt: new Date(NOW.getTime() - 3 * 86_400_000), result: "email_sent" });
    await tickAt(later);
    expect((await row(db, "pi_1")).status).toBe("failed_unrecovered");
    expect((await row(db, "pi_2")).status).toBe("active");
  });

  it("keeps waiting while the customer has had today's emails, and starts once they allow it", async () => {
    const db = await twoFailures();
    await db
      .update(schema.recoverySteps)
      .set({ executedAt: new Date(later.getTime() - HOUR_MS), result: "email_sent" });
    await tickAt(later);
    expect((await row(db, "pi_1")).status).toBe("failed_unrecovered");
    expect(await row(db, "pi_2")).toEqual({ status: "waiting", steps: [] });
    await tickAt(new Date(later.getTime() + 86_400_000));
    expect((await row(db, "pi_2")).status).toBe("active");
  });

  it("paid or canceled while it waits, it resolves as usual and is never emailed", async () => {
    const db = await twoFailures();
    pis.pi_2.status = "succeeded";
    await paidLater("pi_2", { amount: 3100, amount_received: 3100 });
    await processConnectedWebhook({} as Env, piEvent("canceled", "pi_3", {}, NOW_S + 60), NOW);
    pis.pi_1.status = "succeeded";
    await paidLater("pi_1");
    await tickAt(later);
    expect(await row(db, "pi_2")).toEqual({ status: "recovered", steps: [] });
    expect(await row(db, "pi_3")).toEqual({ status: "cancelled", steps: [] });
  });
});

describe("the check before a one-time payment email is sent", () => {
  const dueAt = new Date(NOW.getTime() + 2 * HOUR_MS);
  const dueRow = async () => (await queryDueRecoverySteps({} as Env, dueAt))[0];
  const held = async () => holdUnowedEmail({} as Env, await dueRow(), dueAt);
  const checkoutSession = (cancel_url: string | null) => ({
    customer_details: { email: "shopper@example.com" },
    status: "expired",
    cancel_url,
  });

  it("sends while the payment is still owed", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    expect(await held()).toBe(false);
    expect((await steps(db)).every((s) => s.attemptCount === 0)).toBe(true);
  });

  it("reads an invoice too: an open one is emailed, and a void one or one whose subscription ended stops", async () => {
    const hold = async (invoice: (typeof harness.invoices)[string], change = {}) => {
      const db = await seed();
      harness.invoices = { pi_1: invoice };
      pis.pi_1 = { status: "requires_payment_method" };
      await failed("pi_1", { receipt_email: "buyer@example.com" });
      const row = { ...(await dueRow()), kind: "invoice", ...change };
      const result = await holdUnowedEmail({} as Env, row, dueAt);
      const [step] = await steps(db);
      return { result, status: (await payments(db))[0].status, tries: step.attemptCount };
    };
    expect(await hold({ status: "open", subscription: "past_due" })).toEqual({
      result: false,
      status: "active",
      tries: 0,
    });
    for (const gone of [{ status: "void" }, { status: "open", subscription: "canceled" }]) {
      expect(await hold(gone)).toEqual({ result: true, status: "cancelled", tries: 0 });
    }
    // Paid, and its event has yet to say who recovered it: the email waits, and the payment stays open for the event.
    expect(await hold({ status: "paid" })).toEqual({ result: true, status: "active", tries: 1 });
    // With the switch off nothing would be sent, so nothing is read or held.
    expect(await hold({ status: "void" }, { liveSendsEnabled: false })).toEqual({
      result: false,
      status: "active",
      tries: 0,
    });
  });

  it("records the recovery when the payment has succeeded and its event never arrived", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    pis.pi_1.status = "succeeded";
    expect(await held()).toBe(true);
    expect((await payments(db))[0].status).toBe("recovered");
    expect((await recoveries(db))[0]).toMatchObject({ amountCents: 2000, stripeFeeCents: 59 });
    expect(await dueRow()).toBeUndefined();
  });

  it("records the recovery when the customer has paid another way since the failure", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    pis.pi_2 = { status: "succeeded", billingEmail: "buyer@example.com" };
    expect(await held()).toBe(true);
    const [row] = await payments(db);
    expect(row.status).toBe("recovered");
    expect(row.processorPaymentId).toBe("pi_2");
  });

  const order = { site_url: 'https://shop.example.com/"quoted"', order_id: "1001" };

  it("records the recovery when the store's order was paid on a new payment, by anyone, for any amount", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", metadata: order };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    pis.pi_2 = {
      status: "succeeded",
      billingEmail: "other@example.com",
      amount: 1800,
      metadata: order,
    };
    expect(await held()).toBe(true);
    const [row] = await payments(db);
    expect(row.status).toBe("recovered");
    expect(row.processorPaymentId).toBe("pi_2");
  });

  it("still writes when the succeeded payment is for another order or another store", async () => {
    await seed();
    pis.pi_1 = { status: "requires_payment_method", metadata: order };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    pis.pi_2 = { status: "succeeded", amount: 1800, metadata: { ...order, order_id: "1002" } };
    pis.pi_3 = {
      status: "succeeded",
      amount: 1800,
      metadata: { ...order, site_url: "https://elsewhere.example.com" },
    };
    expect(await held()).toBe(false);
  });

  it("falls back to the payer and amount when Stripe refuses search, and holds the email when search fails", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", metadata: order };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    harness.searchError = "StripeInvalidRequestError";
    expect(await held()).toBe(false);
    harness.searchError = "StripeAPIError";
    expect(await held()).toBe(true);
    expect((await payments(db))[0].status).toBe("active");
  });

  it("holds the email while the order's new payment is clearing, and stops once it was refunded", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", metadata: order };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    const due = await dueRow();
    const hold = () => holdUnowedEmail({} as Env, due, dueAt);
    pis.pi_2 = { status: "processing", metadata: order };
    expect(await hold()).toBe(true);
    expect((await payments(db))[0].status).toBe("active");
    pis.pi_2 = { status: "succeeded", refunded: true, metadata: order };
    expect(await hold()).toBe(true);
    expect((await payments(db))[0].status).toBe("cancelled");
  });

  it("records one recovery when two failed attempts at an order were paid by a third", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", metadata: order };
    pis.pi_2 = { status: "requires_payment_method", metadata: order };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    await failed("pi_2", { receipt_email: "other@example.com" });
    pis.pi_3 = { status: "succeeded", metadata: order };
    const first = await dueRow();
    for (const row of await payments(db)) {
      const due = { ...first, failedPaymentId: row.id, invoiceId: row.stripeInvoiceId };
      await holdUnowedEmail({} as Env, due, dueAt);
    }
    expect(await recoveries(db)).toHaveLength(1);
    expect((await payments(db)).map((p) => p.status).sort()).toEqual(["cancelled", "recovered"]);
  });

  it("records a store subscription's payment and writes nothing, because only the store takes the new card", async () => {
    const db = await seed();
    pis.pi_1 = {
      status: "requires_payment_method",
      metadata: { ...order, payment_type: "recurring" },
    };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    expect(await payments(db)).toHaveLength(1);
    const made = await steps(db);
    expect(made.length).toBeGreaterThan(0);
    expect(made.map((s) => s.result)).toEqual(made.map(() => "email_skipped_store_subscription"));
  });

  it("writes about a subscription's payment when the store's own page is on it", async () => {
    const db = await seed();
    const store = { ...order, site_url: "https://shop.example.com", payment_type: "recurring" };
    pis.pi_1 = {
      status: "requires_payment_method",
      metadata: { ...store, foxhound_pay_url: "https://shop.example.com/checkout/order-pay/1001/" },
    };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    const made = await steps(db);
    expect(made.length).toBeGreaterThan(0);
    expect(made.map((s) => s.result)).toEqual(made.map(() => null));
  });

  it("adds no second row for a store's retry of an order already being written about", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", metadata: order };
    pis.pi_2 = { status: "requires_payment_method", metadata: order };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    await failed("pi_2", { receipt_email: "buyer@example.com" });
    expect((await payments(db)).map((p) => p.stripeInvoiceId)).toEqual(["pi_1"]);
  });

  it("records the recovery from the succeeded event of a new payment for the order, whatever its amount", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", metadata: order };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    pis.pi_2 = { status: "succeeded", metadata: order };
    await processConnectedWebhook(
      {} as Env,
      piEvent(
        "succeeded",
        "pi_2",
        { amount_received: 1800, receipt_email: "buyer@example.com", metadata: order },
        NOW_S + 60,
      ),
      NOW,
    );
    expect((await recoveries(db))[0]).toMatchObject({ amountCents: 1800 });
  });

  it("stops the recovery of a payment the merchant canceled, when that event never arrived", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    pis.pi_1.status = "canceled";
    expect(await held()).toBe(true);
    expect((await payments(db))[0].status).toBe("cancelled");
    expect((await steps(db)).map((s) => s.result)).toEqual(["cancelled", "cancelled", "cancelled"]);
  });

  it("still writes to a Checkout customer whose session expired while there is somewhere to send them", async () => {
    const db = await seed();
    pis.pi_co = { status: "requires_payment_method", session: checkoutSession(null) };
    await failed("pi_co");
    pis.pi_co = { status: "canceled", session: checkoutSession("https://shop.example/cart") };
    expect(await held()).toBe(false);
    expect((await payments(db))[0].status).toBe("active");
  });

  it("ends a Checkout payment's emails once nothing is left to send the customer to, and settles it as not recovered", async () => {
    const db = await seed();
    pis.pi_co = { status: "requires_payment_method", session: checkoutSession(null) };
    await failed("pi_co");
    pis.pi_co.status = "canceled";
    expect(await held()).toBe(true);
    expect([...new Set((await steps(db)).map((s) => s.result))]).toEqual([
      "email_skipped_checkout_closed",
    ]);
    const [fp] = await payments(db);
    expect(await flipExhaustedSequences({} as Env, dueAt)).toEqual([
      { failedPaymentId: fp.id, accountId: ACCOUNT_ID },
    ]);
    expect((await payments(db))[0].status).toBe("failed_unrecovered");
  });

  it("waits out a backoff while the payment cannot be confirmed owed, and gives the step up after five waits", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    const first = (await dueRow()).stepId;
    const step = async () => (await steps(db).where(eq(schema.recoverySteps.id, first)))[0];
    const makeDue = () =>
      db
        .update(schema.recoverySteps)
        .set({ nextRetryAt: dueAt })
        .where(eq(schema.recoverySteps.id, first));
    // Settling, authorized, and Stripe unreadable are all "not known to be owed".
    for (const status of ["processing", "requires_capture"]) {
      pis.pi_1.status = status;
      const row = await dueRow();
      expect(await holdUnowedEmail({} as Env, row, dueAt), status).toBe(true);
      // Not due again until the backoff has passed.
      expect(await dueRow()).toBeUndefined();
      await makeDue();
    }
    expect(await step()).toMatchObject({ attemptCount: 2, executedAt: null, result: null });
    harness.stripeDown = true;
    for (let wait = 3; wait <= SEND_MAX_ATTEMPTS; wait += 1) {
      expect(await held()).toBe(true);
      if (wait < SEND_MAX_ATTEMPTS) {
        // Each wait is counted, and is longer than the one before it.
        expect(await step()).toMatchObject({
          attemptCount: wait,
          lastAttemptError: "Stripe could not be read",
          nextRetryAt: new Date(dueAt.getTime() + SEND_RETRY_BACKOFF_MINUTES[wait - 1] * 60_000),
          executedAt: null,
          result: null,
        });
      }
      await makeDue();
    }
    expect(await step()).toMatchObject({
      attemptCount: SEND_MAX_ATTEMPTS,
      executedAt: dueAt,
      result: "email_skipped_unconfirmed",
    });
    // The payment's later emails are still to come.
    expect((await payments(db))[0].status).toBe("active");
    expect((await steps(db)).filter((s) => s.result === null)).toHaveLength(2);
  });

  it("a hundred held emails do not keep another payment's due step from running on the next tick", async () => {
    const db = await seed();
    const tickAt = new Date(NOW.getTime() + 3 * HOUR_MS);
    const payment = (i: number, kind: string) => ({
      id: `fp_${i}`,
      accountId: ACCOUNT_ID,
      stripeConnectionId: CONNECTION_ID,
      stripeEventId: `evt_seed_${i}`,
      stripeInvoiceId: `pi_held_${i}`,
      stripeCustomerId: "",
      customerEmail: `buyer${i}@example.com`,
      amountCents: 2000,
      currency: "usd",
      declineCategory: "soft",
      status: "active",
      detectedAt: NOW,
      kind,
    });
    const step = (i: number, scheduledAt: Date) => ({
      id: `step_${i}`,
      failedPaymentId: `fp_${i}`,
      accountId: ACCOUNT_ID,
      stepType: "email_day1",
      stepNumber: 1,
      scheduledAt,
    });
    for (let i = 0; i < RECOVERY_TICK_LIMIT; i += 1) {
      await db.insert(schema.failedPayments).values(payment(i, "payment"));
      await db.insert(schema.recoverySteps).values(step(i, new Date(NOW.getTime() + HOUR_MS)));
    }
    // Due later than every held step, so the tick's oldest-first hundred never reaches it while they stay due.
    await db.insert(schema.failedPayments).values(payment(999, "invoice"));
    await db.insert(schema.recoverySteps).values(step(999, new Date(NOW.getTime() + 2 * HOUR_MS)));
    // Stripe answers for the invoice alone: none of the hundred can be read.
    harness.invoices = { pi_held_999: { status: "open" } };
    const runEmail = vi.fn(async () => ({}));
    const tick = () =>
      runRecoveryTick({} as Env, {
        runEmail,
        checkGuards: async () => ({ tickEnabled: true, accountEligible: true }),
        flipExhausted: async () => [],
      });
    vi.useFakeTimers({ now: tickAt, toFake: ["Date"] });
    try {
      await tick();
      expect(runEmail).not.toHaveBeenCalled();
      // Every held step was written: counted, and not due again until its backoff has passed.
      const held = (await steps(db)).filter((s) => s.id !== "step_999");
      expect(held).toHaveLength(RECOVERY_TICK_LIMIT);
      expect(
        held.every((s) => s.attemptCount === 1 && s.nextRetryAt !== null && s.nextRetryAt > tickAt),
      ).toBe(true);
      await tick();
    } finally {
      vi.useRealTimers();
    }
    expect(runEmail).toHaveBeenCalledTimes(1);
    expect(runEmail.mock.calls[0]).toMatchObject([{}, { stepId: "step_999" }]);
  });
});

describe("the merchant turns one-time payment emails off after a payment has failed", () => {
  it("skips the emails still to come, and says why", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method" };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    await db.update(schema.accounts).set({ liveSendsEnabled: true, oneTimeEmailsEnabled: false });
    const [row] = await queryDueRecoverySteps({} as Env, new Date(NOW.getTime() + 2 * HOUR_MS));
    const send = vi.fn();
    const result = await executeEmailStep({} as Env, toEmailContext(row), { send });
    expect(result).toMatchObject({ sent: false, result: "email_skipped_one_time_off" });
    expect(send).not.toHaveBeenCalled();
    const [step] = await steps(db).where(eq(schema.recoverySteps.id, row.stepId));
    expect(step.result).toBe("email_skipped_one_time_off");
    expect(stepTookEffect(step)).toBe(false);
    // With all of the account's customer emails off as well, that is the reason given: it is the wider switch.
    const bothOff = { ...toEmailContext(row), liveSendsEnabled: false };
    expect(await executeEmailStep({} as Env, bothOff, { send })).toMatchObject({
      sent: false,
      result: "email_skipped_sends_off",
    });
    expect(send).not.toHaveBeenCalled();
  });
});
