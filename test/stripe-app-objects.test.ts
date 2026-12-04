import { describe, expect, it } from "vitest";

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
    expect(await invoicePanel(db, "acc_1", "in_1")).toEqual({
      id: "fp_new",
      invoiceId: "in_1",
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
      path: "/recovery/payments/fp_new",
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
    const outcome = (o: Partial<RecoveryStepRow>) =>
      panelStep({ ...base, stepType: "email_day3", ...o });
    expect(outcome({ executedAt: null }).outcome).toBe("Scheduled");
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
    ).toBe("Skipped");
    expect(outcome({ result: "email_failed" }).outcome).toBe("Not sent");
    expect(outcome({ result: "email_sent" }).outcome).toBe("Sent");
    expect(outcome({ result: "email_sent", openedAt: AT }).outcome).toBe("Opened");
    expect(outcome({ result: "email_sent", openedAt: AT, clickedAt: AT }).outcome).toBe("Clicked");
    expect(
      outcome({ result: "email_sent", clickedAt: AT, clickSuspectReason: "too_fast" }).outcome,
    ).toBe("Opened");
    expect(outcome({ stepType: "card_update", result: "card_updated" }).label).toBe("Card updated");
  });

  it("knows nothing of an invoice that never failed, or one another account worked", async () => {
    const db = await seeded();
    expect(await invoicePanel(db, "acc_1", "in_none")).toBeNull();
    expect(await invoicePanel(db, "acc_1", "in_2")).toBeNull();
  });

  it("lists a customer's recoveries and disputes newest first, the account's own only", async () => {
    const db = await seeded();
    const panel = await customerPanel(db, "acc_1", "cus_a");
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
        path: "/disputes/d_1",
      },
    ]);
    expect(await customerPanel(db, "acc_1", "cus_none")).toEqual({ recoveries: [], disputes: [] });
  });

  it("finds the disputes on one payment by its payment intent, the account's own only", async () => {
    const db = await seeded();
    const { disputes: found } = await paymentPanel(db, "acc_1", "pi_a");
    expect(found.map((d) => d.id)).toEqual(["d_1"]);
    expect(await paymentPanel(db, "acc_1", "pi_none")).toEqual({ disputes: [] });
  });

  it("finds the disputes on a Charges API payment by its charge, the account's own only", async () => {
    const db = await seeded();
    const { disputes: found } = await paymentPanel(db, "acc_1", "ch_d_1");
    expect(found.map((d) => d.id)).toEqual(["d_1"]);
    expect(await paymentPanel(db, "acc_1", "ch_d_2")).toEqual({ disputes: [] });
  });
});
