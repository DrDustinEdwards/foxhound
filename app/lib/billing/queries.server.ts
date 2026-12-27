import { and, eq } from "drizzle-orm";
import { inList } from "@dustinedwards/site-runtime/d1";

import type { Db } from "~/db";
import {
  adminAuditLog,
  billingInvoices,
  billingLineItems,
  disputes,
  recoveredPayments,
  recoverySteps,
} from "~/db";

// Read-only billing ledger models. Fees are already stored in billing_line_items (run.ts).

export type BillingInvoiceRow = typeof billingInvoices.$inferSelect;
type BillingLineItemRow = typeof billingLineItems.$inferSelect;
type RecoveredPaymentRow = typeof recoveredPayments.$inferSelect;

export interface EnrichedLineItem {
  lineItem: BillingLineItemRow;
  recoveredPayment: RecoveredPaymentRow | null;
  /** The recovery step that earned the recovery, if any. */
  creditedStepType: string | null;
  dispute: typeof disputes.$inferSelect | null;
  adminAuditEntry: typeof adminAuditLog.$inferSelect | null;
}

/** One query per evidence table, not one per row. */
async function enrichLineItems(
  db: Db,
  lineItems: BillingLineItemRow[],
): Promise<EnrichedLineItem[]> {
  const recoveredPaymentIds = lineItems
    .map((l) => l.recoveredPaymentId)
    .filter((v): v is string => v != null);
  const disputeIds = lineItems.map((l) => l.disputeId).filter((v): v is string => v != null);
  const auditIds = lineItems.map((l) => l.adminAuditLogId).filter((v): v is string => v != null);

  const [recoveredRows, disputeRows, auditRows] = await Promise.all([
    recoveredPaymentIds.length
      ? db.select().from(recoveredPayments).where(inList(recoveredPayments.id, recoveredPaymentIds))
      : Promise.resolve([]),
    disputeIds.length
      ? db.select().from(disputes).where(inList(disputes.id, disputeIds))
      : Promise.resolve([]),
    auditIds.length
      ? db.select().from(adminAuditLog).where(inList(adminAuditLog.id, auditIds))
      : Promise.resolve([]),
  ]);

  const stepIds = recoveredRows
    .map((r) => r.recoveredByStepId)
    .filter((v): v is string => v != null);
  const stepRows = stepIds.length
    ? await db
        .select({ id: recoverySteps.id, stepType: recoverySteps.stepType })
        .from(recoverySteps)
        .where(inList(recoverySteps.id, stepIds))
    : [];

  const recoveredById = new Map(recoveredRows.map((r) => [r.id, r]));
  const disputeById = new Map(disputeRows.map((d) => [d.id, d]));
  const auditById = new Map(auditRows.map((a) => [a.id, a]));
  const stepTypeById = new Map(stepRows.map((s) => [s.id, s.stepType]));

  return lineItems.map((lineItem) => {
    const recoveredPayment = lineItem.recoveredPaymentId
      ? (recoveredById.get(lineItem.recoveredPaymentId) ?? null)
      : null;
    return {
      lineItem,
      recoveredPayment,
      creditedStepType:
        recoveredPayment?.recoveredByStepId != null
          ? (stepTypeById.get(recoveredPayment.recoveredByStepId) ?? null)
          : null,
      dispute: lineItem.disputeId ? (disputeById.get(lineItem.disputeId) ?? null) : null,
      adminAuditEntry: lineItem.adminAuditLogId
        ? (auditById.get(lineItem.adminAuditLogId) ?? null)
        : null,
    };
  });
}

export interface FreeLedgerEntry {
  recoveredPayment: RecoveredPaymentRow;
}

export interface BillingLedger {
  /** Newest first. */
  lineItems: EnrichedLineItem[];
  /** stripe_baseline recoveries, newest first. Never billed, so no line item joins them. */
  freeRecoveries: FreeLedgerEntry[];
}

/** Every fee ever billed, plus every baseline recovery. */
export async function getBillingLedger(db: Db, accountId: string): Promise<BillingLedger> {
  const [lineItemRows, freeRows] = await Promise.all([
    db.select().from(billingLineItems).where(eq(billingLineItems.accountId, accountId)),
    db
      .select()
      .from(recoveredPayments)
      .where(
        and(
          eq(recoveredPayments.accountId, accountId),
          eq(recoveredPayments.attributionKind, "stripe_baseline"),
        ),
      ),
  ]);

  const enriched = await enrichLineItems(db, lineItemRows);

  return {
    lineItems: enriched.sort(
      (a, b) => b.lineItem.createdAt.getTime() - a.lineItem.createdAt.getTime(),
    ),
    freeRecoveries: freeRows
      .sort((a, b) => b.recoveredAt.getTime() - a.recoveredAt.getTime())
      .map((recoveredPayment) => ({ recoveredPayment })),
  };
}

export async function listBillingInvoices(db: Db, accountId: string): Promise<BillingInvoiceRow[]> {
  const rows = await db
    .select()
    .from(billingInvoices)
    .where(eq(billingInvoices.accountId, accountId));
  return rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

export interface BillingInvoiceDetail {
  invoice: BillingInvoiceRow;
  lineItems: EnrichedLineItem[];
}

/** Null when the id does not exist or belongs to another account. */
export async function getBillingInvoiceDetail(
  db: Db,
  accountId: string,
  invoiceId: string,
): Promise<BillingInvoiceDetail | null> {
  const rows = await db
    .select()
    .from(billingInvoices)
    .where(and(eq(billingInvoices.id, invoiceId), eq(billingInvoices.accountId, accountId)))
    .limit(1);
  const invoice = rows[0];
  if (!invoice) return null;

  const lineItemRows = await db
    .select()
    .from(billingLineItems)
    .where(
      and(eq(billingLineItems.invoiceId, invoiceId), eq(billingLineItems.accountId, accountId)),
    );
  const enriched = await enrichLineItems(db, lineItemRows);

  return {
    invoice,
    lineItems: enriched.sort(
      (a, b) => a.lineItem.createdAt.getTime() - b.lineItem.createdAt.getTime(),
    ),
  };
}
