import { eq } from "drizzle-orm";
import { expect, it } from "vitest";

import { buildGuardedDisputeLineInsert, buildGuardedRecoveryLineInsert } from "~/db/billable";
import * as schema from "~/db/schema";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addFailedPayment } from "./helpers/seed";

// The guarded fee insert re-checks the whole billable predicate as it writes, the account's
// eligibility included: a pause landing after the billing read must stop the fee line.

const RECOVERED_AT = new Date("2026-06-01T00:00:00.000Z");
const AS_OF = new Date("2026-07-21T00:00:00.000Z");

async function insertFor(processingPaused: boolean) {
  const { db, sqlite } = createInMemoryDb();
  addAccount(sqlite, { processingPaused });
  addFailedPayment(sqlite, { amountCents: 10_000, status: "recovered" });
  await db.insert(schema.recoveredPayments).values({
    id: "rec_1",
    accountId: "acct_1",
    failedPaymentId: "fp_1",
    recoveredAt: RECOVERED_AT,
    amountCents: 10_000,
    currency: "usd",
    recoveryMethod: "foxhound_retry",
    attributionKind: "foxhound_retry",
  });
  await db.insert(schema.billingInvoices).values({
    id: "binv_1",
    accountId: "acct_1",
    currency: "usd",
    periodStart: RECOVERED_AT,
    periodEnd: AS_OF,
    status: "draft",
    totalCents: 0,
    idempotencyKey: "k",
    createdAt: AS_OF,
  });
  await buildGuardedRecoveryLineInsert(db, {
    lineItemId: "bli_1",
    invoiceId: "binv_1",
    accountId: "acct_1",
    currency: "usd",
    recoveredPaymentId: "rec_1",
    feeCents: 2_000,
    refundedCents: 0,
    description: "Recovery fee",
    createdAt: AS_OF,
    asOfMs: AS_OF.getTime(),
  });
  return db.select().from(schema.billingLineItems).where(eq(schema.billingLineItems.id, "bli_1"));
}

it.each([
  ["writes the fee line for an eligible account", false, 1],
  ["writes nothing when the account was paused after the read", true, 0],
])("%s", async (_name, paused, lines) => {
  expect(await insertFor(paused)).toHaveLength(lines);
});

/** A won, Foxhound-submitted dispute with a stored 15,000 fee, then the guarded insert for `feeCents`. */
async function disputeInsertFor(opts: { processingPaused?: boolean; feeCents?: number }) {
  const { db, sqlite } = createInMemoryDb();
  addAccount(sqlite, { processingPaused: opts.processingPaused ?? false });
  await db.insert(schema.disputes).values({
    id: "dsp_1",
    accountId: "acct_1",
    stripeDisputeId: "dp_1",
    stripeChargeId: "ch_1",
    amountCents: 200_000,
    currency: "usd",
    reason: "fraudulent",
    status: "won",
    state: "resolved_won",
    submittedAt: RECOVERED_AT,
    resolvedAt: RECOVERED_AT,
    resolvedFeeCents: 15_000,
    resolvedFeeCurrency: "usd",
    createdAt: RECOVERED_AT,
  });
  await db.insert(schema.disputeApprovals).values({
    id: "appr_1",
    disputeId: "dsp_1",
    accountId: "acct_1",
    evidenceVersionHash: "hash",
    approvedAt: RECOVERED_AT,
  });
  await db.insert(schema.billingInvoices).values({
    id: "binv_1",
    accountId: "acct_1",
    currency: "usd",
    periodStart: RECOVERED_AT,
    periodEnd: AS_OF,
    status: "draft",
    totalCents: 0,
    idempotencyKey: "k",
    createdAt: AS_OF,
  });
  await buildGuardedDisputeLineInsert(db, {
    lineItemId: "bli_1",
    invoiceId: "binv_1",
    accountId: "acct_1",
    currency: "usd",
    disputeId: "dsp_1",
    feeCents: opts.feeCents ?? 15_000,
    description: "Dispute fee",
    createdAt: AS_OF,
    asOfMs: AS_OF.getTime(),
  });
  return db.select().from(schema.billingLineItems);
}

it("writes the dispute fee line for an eligible account, as the plain insert did", async () => {
  expect(await disputeInsertFor({})).toMatchObject([
    {
      id: "bli_1",
      type: "dispute_fee",
      disputeId: "dsp_1",
      recoveredPaymentId: null,
      amountCents: 15_000,
      feeCents: 15_000,
      refundedCents: 0,
      createdAt: AS_OF,
    },
  ]);
});

it.each([
  ["the account was paused after the read", { processingPaused: true }],
  ["the stored fee changed after the read", { feeCents: 40_000 }],
])("writes no dispute fee line when %s", async (_name, opts) => {
  expect(await disputeInsertFor(opts)).toHaveLength(0);
});
