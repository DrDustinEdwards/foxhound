import { BILLABLE_ATTRIBUTION_KINDS, RECOVERY_MATURITY_MS } from "~/lib/constants";

// Row-level billable predicates for in-memory callers. Keep in step with app/db/billable.ts's SQL.

export interface BillableRecoveryRow {
  // `undefined` (an insert row that never set it) fails closed: never billable.
  attributionKind?: string;
  recoveredAt: Date;
  refundedAt?: Date | null;
  disputedAt?: Date | null;
  deletedAt?: Date | null;
}

/** Mirrors billableRecoveryRowConditions. `== null` treats an omitted column like NULL. */
export function isBillableRecoveryRow(row: BillableRecoveryRow, asOfMs: number): boolean {
  const maturityCutoffMs = asOfMs - RECOVERY_MATURITY_MS;
  return (
    row.attributionKind !== undefined &&
    (BILLABLE_ATTRIBUTION_KINDS as readonly string[]).includes(row.attributionKind) &&
    row.recoveredAt.getTime() <= maturityCutoffMs &&
    row.refundedAt == null &&
    row.disputedAt == null &&
    row.deletedAt == null
  );
}

export interface BillableDisputeRow {
  state?: string;
  submittedAt?: Date | null;
  resolvedAt?: Date | null;
  resolvedFeeCents?: number | null;
}

/**
 * Mirrors billableDisputeRowConditions plus getBillableDisputes' dispute_approvals join, which `hasApproval` stands
 * in for.
 */
export function isBillableDisputeRow(
  dispute: BillableDisputeRow,
  hasApproval: boolean,
  asOfMs: number,
): boolean {
  return (
    dispute.state === "resolved_won" &&
    dispute.submittedAt != null &&
    hasApproval &&
    dispute.resolvedAt != null &&
    dispute.resolvedAt.getTime() <= asOfMs &&
    dispute.resolvedFeeCents != null
  );
}
