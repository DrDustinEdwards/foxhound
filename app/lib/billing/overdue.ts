import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  lt,
  notLike,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";

import { accounts, billingInvoices, type Db } from "~/db";
import { DAY_MS, DEMO_ACCOUNT_ID_PREFIX, INVOICE_DAYS_UNTIL_DUE } from "~/lib/constants";

// NEW WORK STOPS WHILE A FEE INVOICE IS OVERDUE. Read from the invoices themselves, never stored on the account, so the
// stop lifts the moment Stripe says the invoice is paid. "New" is by date: a payment that failed or a dispute opened
// before the due date is finished as usual. Not processing_paused, which also stops the billing run and its retries.

/** Sent to the merchant and not paid. A draft was never sent; paid and void owe nothing. */
const UNPAID_STATUSES = ["finalized", "payment_failed", "uncollectible", "gave_up"];

/** When an invoice falls due, in ms. */
export function invoiceDueAt(): SQL {
  return sql`${billingInvoices.finalizedAt} + ${INVOICE_DAYS_UNTIL_DUE * DAY_MS}`;
}

/** The invoice was due before `at`, on an account that is billed at all. */
function overdueInvoiceCondition(at: SQL): SQL {
  return and(
    inArray(billingInvoices.status, UNPAID_STATUSES),
    isNotNull(billingInvoices.stripeInvoiceId),
    lt(invoiceDueAt(), at),
    eq(accounts.billingExempt, false),
    notLike(accounts.id, `${DEMO_ACCOUNT_ID_PREFIX}%`),
  ) as SQL;
}

/** TRUE when the row's account still owes an invoice that was already overdue when the row began. */
export function beganWhileOverdue(accountId: AnyColumn, beganAt: AnyColumn): SQL<number> {
  return sql<number>`exists (
    select 1 from ${billingInvoices} inner join ${accounts} on ${accounts.id} = ${billingInvoices.accountId}
    where ${billingInvoices.accountId} = ${accountId} and ${overdueInvoiceCondition(sql`${beganAt}`)}
  )`;
}

/** The oldest invoice the account owes that was overdue at `at`, with Stripe's page to pay it on, or null. */
export async function readOverdueInvoice(
  db: Db,
  accountId: string,
  at: Date,
): Promise<{ payUrl: string | null } | null> {
  const [row] = await db
    .select({ payUrl: billingInvoices.stripeInvoiceUrl })
    .from(billingInvoices)
    .innerJoin(accounts, eq(accounts.id, billingInvoices.accountId))
    .where(
      and(eq(billingInvoices.accountId, accountId), overdueInvoiceCondition(sql`${at.getTime()}`)),
    )
    .orderBy(asc(billingInvoices.finalizedAt))
    .limit(1);
  return row ?? null;
}
