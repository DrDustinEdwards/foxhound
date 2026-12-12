import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { accounts, disputes, failedPayments, recoveredPayments, recoverySteps } from "~/db";
import type { RecoveryStepRow } from "~/lib/recovery/queries.server";
import {
  customerPanel,
  invoicePanel,
  panelStep,
  paymentPanel,
} from "~/lib/stripe-app/objects.server";

import { createInMemoryDb } from "./helpers/inmemory-db";

// The Stripe App's detail panels: what Foxhound knows about one invoice or customer, only ever the linked account's.

// Each account's one connection. These rows carry no connection id, which only a sole connection may read.
const ACC_1 = { accountId: "acc_1", connectionId: "conn_1", sole: true };
const ACC_2 = { accountId: "acc_2", connectionId: "conn_2", sole: true };
const AT = new Date("2026-11-20T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

async function seeded() {
  const { db } = createInMemoryDb();
  await db.insert(accounts).values([
    { id: "acc_1", name: "Acme", createdAt: AT },
    { id: "acc_2", name: "Other", createdAt: AT },
  ]);
  const payment = (
    id: string,
    o: {
      accountId?: string;
      invoice?: string;
      customer?: string;
      status?: string;
      daysAgo?: number;
    } = {},
  ) => ({
    id,
    accountId: o.accountId ?? "acc_1",
    stripeEventId: `evt_${id}`,
    stripeInvoiceId: o.invoice ?? `in_${id}`,
    stripeCustomerId: o.customer ?? "cus_a",
    customerEmail: "a@example.com",
    amountCents: 2_500,
    currency: "usd",
    declineCategory: "soft",
    status: o.status ?? "active",
    detectedAt: new Date(AT.getTime() - (o.daysAgo ?? 0) * DAY),
    isRenewalNoise: false,
  });
  await db
    .insert(failedPayments)
    .values([
      payment("fp_old", { invoice: "in_1", status: "recovered", daysAgo: 30 }),
      payment("fp_new", { invoice: "in_1" }),
      payment("fp_other", { accountId: "acc_2", invoice: "in_2", customer: "cus_a" }),
    ]);
  await db.insert(recoveredPayments).values({
    id: "rp_1",
    accountId: "acc_1",
    failedPaymentId: "fp_old",
    recoveredAt: new Date(AT.getTime() - 25 * DAY),
    amountCents: 2_500,
    currency: "usd",
    recoveryMethod: "retry",
    attributionKind: "foxhound_retry",
  });
  const step = (id: string, n: number, dayOffset: number, executed: boolean) => ({
    id,
    accountId: "acc_1",
    failedPaymentId: "fp_new",
    stepType: "retry_early",
    stepNumber: n,
    scheduledAt: new Date(AT.getTime() + dayOffset * DAY),
    executedAt: executed ? new Date(AT.getTime() + dayOffset * DAY) : null,
  });
  await db
    .insert(recoverySteps)
    .values([step("s1", 1, 0, true), step("s3", 3, 5, false), step("s2", 2, 2, false)]);
  const dispute = (id: string, accountId: string) => ({
    id,
    accountId,
    stripeDisputeId: `dp_${id}`,
    stripeChargeId: `ch_${id}`,
    stripePaymentIntentId: "pi_a",
    stripeCustomerId: "cus_a",
    amountCents: 9_900,
    currency: "usd",
    reason: "fraudulent",
    status: "needs_response",
    state: "pending_review",
    evidenceDeadline: new Date(AT.getTime() + 3 * DAY),
    createdAt: AT,
  });
  await db.insert(disputes).values([dispute("d_1", "acc_1"), dispute("d_2", "acc_2")]);
  return db;
}

describe("the Stripe App's detail panels", () => {
  it("shows an invoice's newest recovery, with its steps and the next one due", async () => {
    const db = await seeded();
    expect(await invoicePanel(db, ACC_1, "in_1")).toEqual({
      id: "fp_new",
      invoiceId: "in_1",
      kind: "invoice",
      kindLabel: "Subscription or invoice",
      hasCustomerEmail: true,
      status: "active",
      statusLabel: "Active",
      amountCents: 2_500,
      currency: "usd",
      detectedAt: AT.toISOString(),
      stepsSent: 1,
      stepsTotal: 3,
      nextStepAt: new Date(AT.getTime() + 2 * DAY).toISOString(),
      recoveredCents: null,
      recoveredAt: null,
      path: "/open?account=acc_1&to=%2Frecovery%2Fpayments%2Ffp_new",
      steps: [
        { label: "Card retry", at: AT.toISOString(), outcome: "Done" },
        {
          label: "Card retry",
          at: new Date(AT.getTime() + 2 * DAY).toISOString(),
          outcome: "Scheduled",
        },
        {
          label: "Card retry",
          at: new Date(AT.getTime() + 5 * DAY).toISOString(),
          outcome: "Scheduled",
        },
      ],
    });

    // A step that ran with the account's emails off is not counted as sent.
    await db
      .update(recoverySteps)
      .set({ stepType: "email_day1", result: "email_skipped_sends_off" })
      .where(eq(recoverySteps.id, "s1"));
    expect(await invoicePanel(db, ACC_1, "in_1")).toMatchObject({ stepsSent: 0, stepsTotal: 3 });
  });

  it("says how each step went, and reads a doubted click as an open", () => {
    const base = {
      ...({} as RecoveryStepRow),
      scheduledAt: AT,
      executedAt: AT,
      result: null,
      openedAt: null,
      clickedAt: null,
      clickSuspectReason: null,
    };
    const outcome = (o: Partial<RecoveryStepRow>, open = true) =>
      panelStep({ ...base, stepType: "email_day3", ...o }, open);
    expect(outcome({ executedAt: null }).outcome).toBe("Scheduled");
    // A step that never ran on a payment that is settled will not run.
    expect(outcome({ executedAt: null }, false).outcome).toBe("Not needed");
    expect(outcome({ executedAt: null, result: "cancelled" }).outcome).toBe("Canceled");
    expect(outcome({ stepType: "retry_day2", result: "retry_succeeded" })).toEqual({
      label: "Card retry",
      at: AT.toISOString(),
      outcome: "Paid",
    });
    expect(outcome({ stepType: "retry_day2", result: "retry_card_declined" }).outcome).toBe(
      "Declined",
    );
    expect(
      outcome({ stepType: "retry_day2", result: "retry_skipped_stripe_retrying" }).outcome,
    ).toBe("Skipped: Stripe is still retrying");
    expect(outcome({ stepType: "retry_day2", result: "retry_no_connection" }).outcome).toBe(
      "Not retried: Stripe is not connected",
    );
    expect(outcome({ result: "email_failed" }).outcome).toBe("Not sent");
    // A test account's emails are off: the step ran and mailed no one.
    expect(outcome({ result: "email_skipped_sends_off" }).outcome).toBe("Not sent");
    expect(outcome({ result: "email_sent" }).outcome).toBe("Sent");
    expect(outcome({ result: "email_sent", openedAt: AT }).outcome).toBe("Opened");
    expect(outcome({ result: "email_sent", openedAt: AT, clickedAt: AT }).outcome).toBe("Clicked");
    expect(
      outcome({ result: "email_sent", clickedAt: AT, clickSuspectReason: "too_fast" }).outcome,
    ).toBe("Opened");
    expect(outcome({ stepType: "card_update", result: "card_updated" }).label).toBe("Card updated");
  });

  it("reads a one-time payment held back from emails as not emailed, not as failed", async () => {
    const db = await seeded();
    await db.insert(failedPayments).values({
      id: "fp_held",
      accountId: "acc_1",
      stripeEventId: "evt_held",
      stripeInvoiceId: "pi_held",
      stripeCustomerId: "cus_a",
      customerEmail: "a@example.com",
      amountCents: 5_700,
      currency: "usd",
      declineCategory: "soft",
      status: "failed_unrecovered",
      kind: "payment",
      detectedAt: AT,
      isRenewalNoise: false,
    });
    await db.insert(recoverySteps).values({
      id: "s_held",
      accountId: "acc_1",
      failedPaymentId: "fp_held",
      stepType: "email_day1",
      stepNumber: 1,
      scheduledAt: AT,
      result: "email_skipped_recipient_limit",
    });
    const panel = await customerPanel(db, ACC_1, "cus_a");
    expect(panel.recoveries.find((r) => r.id === "fp_held")).toMatchObject({
      status: "failed_unrecovered",
      statusLabel: "Not emailed",
    });
  });

  it("knows nothing of an invoice that never failed, or one another account worked", async () => {
    const db = await seeded();
    expect(await invoicePanel(db, ACC_1, "in_none")).toBeNull();
    expect(await invoicePanel(db, ACC_1, "in_2")).toBeNull();
  });

  it("lists a customer's recoveries and disputes newest first, the account's own only", async () => {
    const db = await seeded();
    const panel = await customerPanel(db, ACC_1, "cus_a");
    expect(panel.recoveries.map((r) => r.id)).toEqual(["fp_new", "fp_old"]);
    expect(panel.recoveries[1]).toMatchObject({
      statusLabel: "Recovered",
      recoveredCents: 2_500,
      nextStepAt: null,
    });
    expect(panel.disputes).toEqual([
      {
        id: "d_1",
        state: "pending_review",
        stateLabel: "Pending review",
        amountCents: 9_900,
        currency: "usd",
        reason: "fraudulent",
        evidenceDeadline: new Date(AT.getTime() + 3 * DAY).toISOString(),
        path: "/open?account=acc_1&to=%2Fdisputes%2Fd_1",
      },
    ]);
    expect(await customerPanel(db, ACC_1, "cus_none")).toEqual({ recoveries: [], disputes: [] });
  });

  it("finds the disputes on one payment by its payment intent or, for the Charges API, its charge, the account's own only", async () => {
    const db = await seeded();
    for (const paymentId of ["pi_a", "ch_d_1"]) {
      const { disputes: found } = await paymentPanel(db, ACC_1, paymentId);
      expect(
        found.map((d) => d.id),
        paymentId,
      ).toEqual(["d_1"]);
    }
    for (const paymentId of ["pi_none", "ch_d_2"]) {
      expect(await paymentPanel(db, ACC_1, paymentId), paymentId).toEqual({
        recovery: null,
        disputes: [],
      });
    }
  });

  describe("one-time payments", () => {
    async function withOneTime() {
      const db = await seeded();
      const oneTime = (id: string, o: Record<string, unknown>) => ({
        id,
        accountId: "acc_1",
        stripeEventId: `evt_${id}`,
        stripeInvoiceId: `pi_${id}`,
        stripeCustomerId: "",
        customerEmail: "",
        kind: "payment",
        amountCents: 4_000,
        currency: "usd",
        declineCategory: "soft",
        status: "active",
        detectedAt: AT,
        isRenewalNoise: false,
        ...o,
      });
      await db.insert(failedPayments).values([
        oneTime("guest", {}),
        oneTime("co", {
          kind: "checkout",
          customerEmail: "c@example.com",
          stripeCustomerId: "cus_a",
        }),
        oneTime("pl", {
          kind: "checkout",
          customerEmail: "c@example.com",
          stripeCustomerId: "cus_a",
          stripePaymentLinkId: "plink_1",
        }),
        oneTime("paidby", {
          customerEmail: "c@example.com",
          processorPaymentId: "pi_second",
          status: "recovered",
        }),
        oneTime("other", { accountId: "acc_2", stripeInvoiceId: "pi_guest", status: "recovered" }),
      ]);
      return db;
    }

    it("finds a failed payment by its own PaymentIntent id, with no email to send to", async () => {
      const db = await withOneTime();
      const { recovery } = await paymentPanel(db, ACC_1, "pi_guest");
      expect(recovery).toMatchObject({
        id: "guest",
        invoiceId: "pi_guest",
        kind: "payment",
        kindLabel: "One-time payment",
        hasCustomerEmail: false,
        stepsTotal: 0,
        nextStepAt: null,
      });
    });

    it("finds it by the PaymentIntent that paid it, and never by another account's row", async () => {
      const db = await withOneTime();
      expect((await paymentPanel(db, ACC_1, "pi_second")).recovery).toMatchObject({
        id: "paidby",
        statusLabel: "Recovered",
      });
      expect((await paymentPanel(db, ACC_2, "pi_guest")).recovery?.id).toBe("other");
      expect((await paymentPanel(db, ACC_1, "ch_guest")).recovery).toBeNull();
    });

    it("lists a customer's one-time payments with its invoice failures", async () => {
      const db = await withOneTime();
      const { recoveries } = await customerPanel(db, ACC_1, "cus_a");
      expect(recoveries.map((r) => [r.id, r.kindLabel])).toEqual(
        expect.arrayContaining([
          ["co", "Checkout payment"],
          ["pl", "Payment Link payment"],
          ["fp_new", "Subscription or invoice"],
        ]),
      );
    });
  });
});
