import { eq } from "drizzle-orm";
import { expect, it } from "vitest";

import { buildGuardedRecoveryLineInsert } from "~/db/billable";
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
