import { and, eq, inArray, notInArray, sql } from "drizzle-orm";

import { accounts, billingInvoices, billingLineItems, getDb } from "~/db";
import { accountBillingEligibleCondition } from "~/db/billable";
import { readInvoiceLineItems, stripeLinesFromRows } from "./invoice-batch";
import {
  STRIPE_CHARGEABLE_TYPES,
  STRIPE_SETTLED_STATUSES,
  type PlatformInvoiceLineInput,
} from "./stripe-invoice";
import { monthKey } from "@dustinedwards/site-runtime/time";

/** A billing_invoices row that has not settled: what the sweep operates on. */
export interface StrandedInvoice {
  id: string;
  accountId: string;
  currency: string;
  status: string;
  stripeInvoiceId: string | null;
  totalCents: number;
  createdAt: Date;
  chargeAttemptCount: number;
  platformCustomerId: string | null;
}

/** Nothing left to collect. */
export const SETTLED_STATUSES = [...STRIPE_SETTLED_STATUSES, "gave_up"];

/**
 * Unsettled fee invoices on billing-eligible accounts, so a merchant who became exempt or paused is no longer chased.
 * A canceled account is: its fees were earned before, and decideFeeRetryAction's caps bound the collection.
 */
export async function queryStrandedInvoices(env: Env, limit: number): Promise<StrandedInvoice[]> {
  const db = getDb(env);
  return db
    .select({
      id: billingInvoices.id,
      accountId: billingInvoices.accountId,
      currency: billingInvoices.currency,
      status: billingInvoices.status,
      stripeInvoiceId: billingInvoices.stripeInvoiceId,
      totalCents: billingInvoices.totalCents,
      createdAt: billingInvoices.createdAt,
      chargeAttemptCount: billingInvoices.chargeAttemptCount,
      platformCustomerId: accounts.platformStripeCustomerId,
    })
    .from(billingInvoices)
    .innerJoin(accounts, eq(accounts.id, billingInvoices.accountId))
    .where(
      and(
        notInArray(billingInvoices.status, SETTLED_STATUSES),
        accountBillingEligibleCondition(),
        // createPlatformInvoice throws on nothing chargeable.
        sql`${billingInvoices.totalCents} > 0`,
        // Adjustment-only invoices have no line Stripe is sent; sweeping would only fail them monthly.
        sql`exists (select 1 from ${billingLineItems} where ${billingLineItems.invoiceId} = ${billingInvoices.id} and ${billingLineItems.amountCents} > 0 and ${inArray(billingLineItems.type, [...STRIPE_CHARGEABLE_TYPES])})`,
      ),
    )
    .limit(limit);
}

/** Rebuilt from committed line items: the billable queries exclude already-billed rows, so return nothing on a retry. */
export async function loadLines(
  env: Env,
  invoiceId: string,
): Promise<{ lines: PlatformInvoiceLineInput[]; periodStart: Date | null }> {
  const db = getDb(env);
  const [invoice] = await db
    .select({
      accountId: billingInvoices.accountId,
      currency: billingInvoices.currency,
      periodStart: billingInvoices.periodStart,
    })
    .from(billingInvoices)
    .where(eq(billingInvoices.id, invoiceId))
    .limit(1);
  if (!invoice) return { lines: [], periodStart: null };
  const rows = await readInvoiceLineItems(db, invoiceId);
  const lines = stripeLinesFromRows(rows, {
    accountId: invoice.accountId,
    periodKey: monthKey(invoice.periodStart),
    currency: invoice.currency,
  });
  return { lines, periodStart: invoice.periodStart };
}
