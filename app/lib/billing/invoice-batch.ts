import { eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import {
  buildGuardedDisputeLineInsert,
  buildGuardedRecoveryLineInsert,
  buildInvoiceTotalFromLines,
} from "~/db/billable";
import type { Db, MoneyWriteBatch } from "~/db";
import { billingInvoices, billingLineItems } from "~/db";

import { feeForCurrency, recoveryFeeCents, unrefundedCents } from "./fees";
import {
  disputeFeeItemIdempotencyKey,
  lineItemIdempotencyKey,
  recoveryFeeItemIdempotencyKey,
  type PlatformInvoiceLineInput,
} from "./stripe-invoice";

export interface BillableRecoveryLite {
  id: string;
  amountCents: number;
  /** Refunded so far; the fee is taken on the rest. */
  refundedCents: number;
}
export interface BillableDisputeLite {
  id: string;
  amountCents: number;
  /** Stored at resolution or by the pricing retry, never recomputed: the fee billed is the fee the merchant was told. */
  resolvedFeeCents: number;
}

export interface InvoiceBatchInput {
  invoiceId: string;
  accountId: string;
  currency: string;
  periodStart: Date;
  periodEnd: Date;
  /** YYYY-MM billed. Keeps each line's Stripe idempotency key stable across retries of the period. */
  periodKey: string;
  idempotencyKey: string;
  createdAt: Date;
  /** The guarded line insert applies the same maturity cutoff as the billable read. */
  asOfMs: number;
  recoveries: BillableRecoveryLite[];
  disputes: BillableDisputeLite[];
}

export interface BuiltInvoiceBatch {
  batch: MoneyWriteBatch;
  totalCents: number;
  lineItemCount: number;
  /** For createPlatformInvoice after the write commits, without a re-query. */
  lines: PlatformInvoiceLineInput[];
}

/** An invoice's committed line items, with the columns a Stripe line key is derived from. */
export function readInvoiceLineItems(db: Db, invoiceId: string) {
  return db
    .select({
      id: billingLineItems.id,
      type: billingLineItems.type,
      amountCents: billingLineItems.amountCents,
      description: billingLineItems.description,
      recoveredPaymentId: billingLineItems.recoveredPaymentId,
      disputeId: billingLineItems.disputeId,
    })
    .from(billingLineItems)
    .where(eq(billingLineItems.invoiceId, invoiceId));
}

/** The Stripe line inputs for committed line items, with the same per-line keys the first attempt used. */
export function stripeLinesFromRows(
  rows: Awaited<ReturnType<typeof readInvoiceLineItems>>,
  ctx: { accountId: string; periodKey: string; currency: string },
): PlatformInvoiceLineInput[] {
  return rows.map((row) => ({
    type: row.type,
    amountCents: row.amountCents,
    description: row.description ?? row.type,
    lineItemId: row.id,
    idempotencyKey: lineItemIdempotencyKey(row, ctx),
  }));
}

/** Re-read after the money batch commits: a guarded line can decline to insert itself. */
export async function readCommittedInvoice(
  db: Db,
  opts: { invoiceId: string; accountId: string; currency: string; periodKey: string },
): Promise<{ totalCents: number; lineItemCount: number; lines: PlatformInvoiceLineInput[] }> {
  const rows = await readInvoiceLineItems(db, opts.invoiceId);
  return {
    totalCents: rows.reduce((sum, row) => sum + row.amountCents, 0),
    lineItemCount: rows.length,
    lines: stripeLinesFromRows(rows, opts),
  };
}

/** The atomic invoice batch. The invoice comes first so the lines' FK resolves inside the transaction. */
export function buildBillingInvoiceBatch(db: Db, input: InvoiceBatchInput): BuiltInvoiceBatch {
  const lineItems: BatchItem<"sqlite">[] = [];
  const lines: PlatformInvoiceLineInput[] = [];
  let total = 0;

  for (const r of input.recoveries) {
    const fee = feeForCurrency(
      recoveryFeeCents(unrefundedCents(r.amountCents, r.refundedCents)),
      input.currency,
    );
    // Nothing chargeable left: no line.
    if (fee <= 0) continue;
    total += fee;
    // Guarded: the database re-evaluates the predicate as the row is written, so a refund landing after the billable
    // read bills nothing.
    lineItems.push(
      buildGuardedRecoveryLineInsert(db, {
        lineItemId: crypto.randomUUID(),
        invoiceId: input.invoiceId,
        accountId: input.accountId,
        currency: input.currency,
        recoveredPaymentId: r.id,
        feeCents: fee,
        refundedCents: r.refundedCents,
        description: "Recovery fee",
        createdAt: input.createdAt,
        asOfMs: input.asOfMs,
      }),
    );
    lines.push({
      type: "recovery_fee",
      amountCents: fee,
      description: "Recovery fee",
      idempotencyKey: recoveryFeeItemIdempotencyKey(
        input.accountId,
        input.periodKey,
        input.currency,
        r.id,
      ),
    });
  }

  for (const d of input.disputes) {
    const fee = d.resolvedFeeCents;
    total += fee;
    lineItems.push(
      buildGuardedDisputeLineInsert(db, {
        lineItemId: crypto.randomUUID(),
        invoiceId: input.invoiceId,
        accountId: input.accountId,
        currency: input.currency,
        disputeId: d.id,
        feeCents: fee,
        description: "Dispute fee",
        createdAt: input.createdAt,
        asOfMs: input.asOfMs,
      }),
    );
    lines.push({
      type: "dispute_fee",
      amountCents: fee,
      description: "Dispute fee",
      idempotencyKey: disputeFeeItemIdempotencyKey(d.id),
    });
  }

  const invoiceInsert = db.insert(billingInvoices).values({
    id: input.invoiceId,
    accountId: input.accountId,
    currency: input.currency,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    status: "draft",
    totalCents: total,
    idempotencyKey: input.idempotencyKey,
    createdAt: input.createdAt,
  });

  // Last, replace the JS total with the sum of the lines that actually landed.
  const batch: MoneyWriteBatch = [
    invoiceInsert,
    ...lineItems,
    buildInvoiceTotalFromLines(db, input.invoiceId),
  ];
  return { batch, totalCents: total, lineItemCount: lineItems.length, lines };
}
