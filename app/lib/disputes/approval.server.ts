import { and, eq, exists, isNull, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import type { Db } from "~/db";
import { disputeApprovals, disputes } from "~/db";
import { SUBMITTED_OR_RESOLVED } from "~/lib/disputes/approval";

/** approval.ts answeredInStripe in SQL, negated. */
export const notAnsweredInStripe = sql`coalesce(${disputes.stripeSubmissionCount}, 0) = 0`;

// Query builders for approve-and-submit (ordering: ./approval.ts). Separate from approval.ts, which the detail page
// imports on the client. Deliberately not a MoneyWriteBatch: it does not go through the money-write DO.
type OperationalBatch = [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]];

export interface PendingApprovalInput {
  disputeId: string;
  accountId: string;
  approvedByUserId: string | null;
  approvedByEmail: string;
  evidenceVersionHash: string;
  approvedAt: Date;
  /**
   * When the approver turned auto-submit on, for an approval the auto-submit
   * job writes from that standing opt-in; null for the merchant's own click.
   */
  standingOptInAt: Date | null;
}

/**
 * Phase A, before the Stripe submission: the durable record that the merchant approved. The unique index on
 * dispute_id fails a concurrent second attempt (isUniqueConstraintError).
 */
export function buildPendingApprovalBatch(db: Db, input: PendingApprovalInput): OperationalBatch {
  return [db.insert(disputeApprovals).values(approvalRow(input))];
}

function approvalRow(input: PendingApprovalInput) {
  return {
    id: crypto.randomUUID(),
    disputeId: input.disputeId,
    accountId: input.accountId,
    approvedByUserId: input.approvedByUserId,
    approvedByEmail: input.approvedByEmail,
    evidenceVersionHash: input.evidenceVersionHash,
    approvedAt: input.approvedAt,
    standingOptInAt: input.standingOptInAt,
  };
}

/** After Stripe refused: the approval goes, unless the dispute was submitted meanwhile. */
export function buildReleaseApproval(db: Db, input: { disputeId: string; accountId: string }) {
  return db.delete(disputeApprovals).where(
    and(
      eq(disputeApprovals.disputeId, input.disputeId),
      eq(disputeApprovals.accountId, input.accountId),
      exists(
        db
          .select({ one: sql`1` })
          .from(disputes)
          .where(
            and(
              eq(disputes.id, input.disputeId),
              eq(disputes.accountId, input.accountId),
              isNull(disputes.submittedAt),
            ),
          ),
      ),
    ),
  );
}

export interface SubmissionConfirmationInput {
  submittedBy: string;
  submittedAt: Date;
  approval: PendingApprovalInput;
}

/**
 * Phase C, after Stripe accepts. Billing keys off submitted_at, so writing it only here means a dispute is billed
 * only if Stripe accepted the evidence. Idempotent, and safe if the dispute already resolved.
 */
export function buildSubmissionConfirmationBatch(
  db: Db,
  input: SubmissionConfirmationInput,
): OperationalBatch {
  const settled = sql.join(
    SUBMITTED_OR_RESOLVED.map((state) => sql`${state}`),
    sql`, `,
  );
  const { disputeId, accountId } = input.approval;
  return [
    db
      .update(disputes)
      .set({
        // A resolved dispute (the closed event can beat this write) keeps its state but still gets the marker.
        state: sql`case when ${disputes.state} in (${settled}) then ${disputes.state} else 'submitted' end`,
        submittedAt: input.submittedAt,
        submittedBy: input.submittedBy,
      })
      .where(
        and(
          eq(disputes.id, disputeId),
          eq(disputes.accountId, accountId),
          isNull(disputes.submittedAt),
        ),
      ),
    // A second request that Stripe refused may have released the record while this one was in flight.
    db.insert(disputeApprovals).values(approvalRow(input.approval)).onConflictDoNothing(),
  ];
}
