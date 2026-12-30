import { byAccountActive } from "~/db/scope";
import type { Db } from "~/db";
import { recoveredPayments } from "~/db";
import { BILLABLE_ATTRIBUTION_KINDS } from "~/lib/constants";
import { type CurrencyAmount, groupSumByCurrency } from "~/lib/money/totals";

/**
 * The audit's "Foxhound adds" band, which the monthly audit email reads: THIS
 * account's own recovered_payments attributed to a Foxhound action, summed per
 * currency. The BILLABLE_ATTRIBUTION_KINDS filter the billing run uses, but
 * gross: refunded and disputed recoveries count, and the email's line says so.
 */
export async function computeFoxhoundAddsCents(
  db: Db,
  accountId: string,
): Promise<CurrencyAmount[]> {
  const rows = await db
    .select({
      currency: recoveredPayments.currency,
      amountCents: recoveredPayments.amountCents,
      attributionKind: recoveredPayments.attributionKind,
    })
    .from(recoveredPayments)
    .where(byAccountActive(recoveredPayments.accountId, recoveredPayments.deletedAt, accountId));

  const billable = new Set<string>(BILLABLE_ATTRIBUTION_KINDS);
  return groupSumByCurrency(
    rows
      .filter((row) => billable.has(row.attributionKind))
      .map((row) => ({ currency: row.currency, cents: row.amountCents })),
  );
}
