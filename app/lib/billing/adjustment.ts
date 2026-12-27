import type { Db, MoneyWriteBatch } from "~/db";
import { billingInvoices, billingLineItems, getDb } from "~/db";
import { logAdminAction } from "~/lib/admin/audit.server";
import { executeMoneyWrite } from "~/lib/money/execute";

// A manual adjustment is its own invoice: a monthly-run one may already be finalized or charged. Invoice and line
// commit atomically through the per-account money-write DO.

interface AdjustmentInvoiceInput {
  invoiceId: string;
  accountId: string;
  currency: string;
  /**
   * Signed minor units: negative credits the merchant, positive corrects a fee
   * upward.
   */
  amountCents: number;
  description: string;
  adminAuditLogId: string;
  createdAt: Date;
  idempotencyKey: string;
}

function buildAdjustmentInvoiceBatch(db: Db, input: AdjustmentInvoiceInput): MoneyWriteBatch {
  return [
    db.insert(billingInvoices).values({
      id: input.invoiceId,
      accountId: input.accountId,
      currency: input.currency,
      // A point-in-time entry, so the period starts and ends at the same instant.
      periodStart: input.createdAt,
      periodEnd: input.createdAt,
      status: "draft",
      totalCents: input.amountCents,
      idempotencyKey: input.idempotencyKey,
      createdAt: input.createdAt,
    }),
    db.insert(billingLineItems).values({
      id: crypto.randomUUID(),
      invoiceId: input.invoiceId,
      accountId: input.accountId,
      type: "adjustment",
      currency: input.currency,
      amountCents: input.amountCents,
      feeCents: null,
      recoveredPaymentId: null,
      disputeId: null,
      adminAuditLogId: input.adminAuditLogId,
      description: input.description,
      createdAt: input.createdAt,
    }),
  ];
}

export interface CreateAdjustmentInput {
  accountId: string;
  currency: string;
  amountCents: number;
  description: string;
  actorEmail: string;
  /** The idempotency anchor, minted at form render: a double-submitted POST carries the same token and no-ops. */
  idempotencyToken: string;
  now: Date;
}

export interface CreateAdjustmentResult {
  invoiceId: string;
  applied: boolean;
}

/** Injected IO for tests. */
export interface CreateAdjustmentDeps {
  db: Db;
  execute: typeof executeMoneyWrite;
}

/** Audit log first, then the invoice and line item as one atomic batch. */
export async function createAdjustment(
  env: Env,
  input: CreateAdjustmentInput,
  deps: Partial<CreateAdjustmentDeps> = {},
): Promise<CreateAdjustmentResult> {
  const db = deps.db ?? getDb(env);
  const execute = deps.execute ?? executeMoneyWrite;

  const idempotencyKey = `adjustment:${input.accountId}:${input.idempotencyToken}`;
  const invoiceId = crypto.randomUUID();

  // Audit first: the line item FKs it (schema CHECK). A deduped replay still records the attempt.
  const auditLogId = await logAdminAction(db, {
    actorEmail: input.actorEmail,
    action: "billing.adjustment.create",
    targetEmail: null,
    metadata: {
      accountId: input.accountId,
      amountCents: input.amountCents,
      currency: input.currency,
      description: input.description,
    },
  });

  const { applied } = await execute(env, {
    accountId: input.accountId,
    idempotencyKey,
    build: (bdb) =>
      buildAdjustmentInvoiceBatch(bdb, {
        invoiceId,
        accountId: input.accountId,
        currency: input.currency,
        amountCents: input.amountCents,
        description: input.description,
        adminAuditLogId: auditLogId,
        createdAt: input.now,
        idempotencyKey,
      }),
  });

  return { invoiceId, applied };
}
