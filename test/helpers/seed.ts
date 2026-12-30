import type Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";

import {
  accounts,
  customerContext,
  failedPayments,
  recoverySteps,
  stripeConnections,
} from "~/db/schema";
import { HOUR_MS } from "~/lib/constants";

// The one way a test creates a merchant, its Stripe connection, a customer and a failed payment. Each
// takes only what the test is about; the rest is filled in. Inserts run at once, on the raw handle from
// createInMemoryDb, and return the row's id.

const AT = new Date(1000);

export function addAccount(
  sqlite: Database.Database,
  values: Partial<typeof accounts.$inferInsert> = {},
): string {
  const row = { id: "acct_1", name: "Acme", createdAt: AT, ...values };
  drizzle(sqlite).insert(accounts).values(row).run();
  return row.id;
}

/** The account's primary website Connect connection. */
export function addConnection(
  sqlite: Database.Database,
  values: Partial<typeof stripeConnections.$inferInsert> = {},
): string {
  const accountId = values.accountId ?? "acct_1";
  const row = {
    id: `conn_${accountId}`,
    accountId,
    stripeUserId: `acct_stripe_${accountId}`,
    stripeAccessToken: "enc",
    isPrimary: true,
    connectedAt: AT,
    createdAt: AT,
    ...values,
  };
  drizzle(sqlite).insert(stripeConnections).values(row).run();
  return row.id;
}

export function addCustomer(
  sqlite: Database.Database,
  values: Partial<typeof customerContext.$inferInsert> = {},
): string {
  const stripeCustomerId = values.stripeCustomerId ?? "cus_1";
  const row = {
    id: `cc_${stripeCustomerId}`,
    accountId: "acct_1",
    stripeCustomerId,
    createdAt: AT,
    updatedAt: AT,
    ...values,
  };
  drizzle(sqlite).insert(customerContext).values(row).run();
  return row.id;
}

export function addFailedPayment(
  sqlite: Database.Database,
  values: Partial<typeof failedPayments.$inferInsert> = {},
): string {
  const id = values.id ?? "fp_1";
  const row = {
    id,
    accountId: "acct_1",
    stripeEventId: `evt_${id}`,
    stripeInvoiceId: `in_${id}`,
    stripeCustomerId: "cus_1",
    customerEmail: "buyer@example.test",
    amountCents: 5000,
    currency: "usd",
    declineCategory: "soft",
    status: "active",
    detectedAt: AT,
    ...values,
  };
  drizzle(sqlite).insert(failedPayments).values(row).run();
  return row.id;
}

/** A planned step of a payment already added, so many hours after it failed. */
export function addStep(sqlite: Database.Database, paymentId: string, type: string, hours: number) {
  const { at, account } = sqlite
    .prepare("SELECT detected_at AS at, account_id AS account FROM failed_payments WHERE id = ?")
    .get(paymentId) as { at: number; account: string };
  drizzle(sqlite)
    .insert(recoverySteps)
    .values({
      accountId: account,
      failedPaymentId: paymentId,
      stepType: type,
      scheduledAt: new Date(at + hours * HOUR_MS),
    })
    .run();
}
