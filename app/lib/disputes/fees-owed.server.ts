import { and, eq, isNotNull } from "drizzle-orm";

import type { Db } from "~/db";
import { billingInvoices, billingLineItems } from "~/db";
import { getBillableDisputes } from "~/db/billable";
import { SETTLED_STATUSES } from "~/lib/billing/stranded-invoices";

import type { CurrencyAmount } from "~/lib/money/totals";

// The disputes list's "Fees owed" card.
// - Pending: exactly the set and fee the next billing run will bill (getBillableDisputes, stored fee snapshot).
// - Invoiced: a dispute_fee line on an unsettled invoice. Settled means the charge-retry sweep's own list, so a failed
//   charge is still owed. A credit note reduces what is owed.

/**
 * The dispute fees an account still owes, one part per fee, in its currency.
 * The caller totals them per currency (groupSumByCurrency).
 */
export async function getDisputeFeesOwed(
  db: Db,
  accountId: string,
  nowMs: number,
): Promise<CurrencyAmount[]> {
  const [pending, invoiced, credits] = await Promise.all([
    getBillableDisputes(db, accountId, nowMs),
    db
      .select({
        id: billingLineItems.id,
        currency: billingLineItems.currency,
        amountCents: billingLineItems.amountCents,
        invoiceStatus: billingInvoices.status,
      })
      .from(billingLineItems)
      .innerJoin(billingInvoices, eq(billingInvoices.id, billingLineItems.invoiceId))
      .where(
        and(
          eq(billingLineItems.accountId, accountId),
          eq(billingInvoices.accountId, accountId),
          eq(billingLineItems.type, "dispute_fee"),
        ),
      ),
    db
      .select({
        creditsLineItemId: billingLineItems.creditsLineItemId,
        amountCents: billingLineItems.amountCents,
      })
      .from(billingLineItems)
      .where(
        and(
          eq(billingLineItems.accountId, accountId),
          eq(billingLineItems.type, "credit"),
          isNotNull(billingLineItems.creditsLineItemId),
        ),
      ),
  ]);

  const creditedCents = new Map<string, number>();
  for (const c of credits) {
    if (!c.creditsLineItemId) continue;
    creditedCents.set(
      c.creditsLineItemId,
      (creditedCents.get(c.creditsLineItemId) ?? 0) + Math.abs(c.amountCents),
    );
  }

  const parts: CurrencyAmount[] = pending.flatMap((d) =>
    d.resolvedFeeCents == null ? [] : [{ currency: d.currency, cents: d.resolvedFeeCents }],
  );
  for (const line of invoiced) {
    if (SETTLED_STATUSES.includes(line.invoiceStatus)) continue;
    const owed = line.amountCents - (creditedCents.get(line.id) ?? 0);
    if (owed > 0) parts.push({ currency: line.currency, cents: owed });
  }
  return parts;
}
