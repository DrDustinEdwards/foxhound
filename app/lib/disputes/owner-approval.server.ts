// An account owner's approve-and-submit of one dispute's saved evidence, shared by the dispute page and the Stripe
// App. The caller has already checked that the approver is the account's owner; this re-checks the dispute against
// the fresh read and runs the submission (approveAndSubmitDispute owns the phase ordering).

import { logEvent } from "@dustinedwards/site-runtime/log";

import type { Db } from "~/db";
import type { DisputeState } from "~/lib/constants";
import { readOverdueInvoice } from "~/lib/billing/overdue";
import {
  canApproveDispute,
  DISPUTE_BILL_OVERDUE,
  EVIDENCE_CHANGED,
  hashEvidence,
  NO_DISPUTE_CONNECTION,
} from "~/lib/disputes/approval";
import {
  approveAndSubmitDispute,
  getConnectionCredential,
  type DisputeDetail,
} from "~/lib/disputes/queries.server";

export type OwnerApprovalResult =
  | { ok: true }
  | { ok: false; error: string; status: 400 | 409 | 500 };

export async function submitOwnerApproval(
  db: Db,
  env: Env,
  accountId: string,
  detail: DisputeDetail,
  approver: { userId: string; email: string },
  /** hashEvidence of what the approver was shown. Version 1.2.7 of the Stripe App sends none. */
  shown: string | null,
): Promise<OwnerApprovalResult> {
  // Re-checked against a fresh read, never a page's own state: the schema enforces the gate (dispute_approvals is unique per dispute); this check just fails fast with a readable message.
  if (!canApproveDispute(detail.dispute.state as DisputeState)) {
    return {
      ok: false,
      error: "This dispute has already been submitted.",
      status: 409,
    };
  }
  if (await readOverdueInvoice(db, accountId, detail.dispute.createdAt)) {
    return { ok: false, error: DISPUTE_BILL_OVERDUE, status: 409 };
  }
  if (shown !== null && shown !== (await hashEvidence(detail.evidence))) {
    return { ok: false, error: EVIDENCE_CHANGED, status: 409 };
  }
  const connection = detail.dispute.stripeConnectionId
    ? await getConnectionCredential(db, detail.dispute.stripeConnectionId)
    : null;
  if (!connection) {
    return { ok: false, error: NO_DISPUTE_CONNECTION, status: 409 };
  }
  try {
    // The submitted package is what the merchant approved: the currently saved evidence, not the raw AI draft.
    const result = await approveAndSubmitDispute(
      db,
      env,
      {
        disputeId: detail.dispute.id,
        accountId,
        stripeDisputeId: detail.dispute.stripeDisputeId,
        connection,
        approvedByUserId: approver.userId,
        approvedByEmail: approver.email,
        approvedAt: new Date(),
        standingOptInAt: null,
      },
      detail.evidence,
    );
    return result.status === "error"
      ? { ok: false, error: result.message, status: 400 }
      : { ok: true };
  } catch (err) {
    // The throw can come before the Stripe call (the pending record, the token) or after it (the confirmation write). In the second case Stripe holds the submission while submitted_at did not land; the pending approval record still exists, so billing safely under-counts until reconciled, never over-bills. Neither caller can know which, so it says so. The whole error goes to the log and to Sentry.
    logEvent(
      "dispute_submit_failed",
      { dispute_id: detail.dispute.id, error: err },
      { level: "error" },
    );
    return {
      ok: false,
      error:
        "Something went wrong while submitting. Stripe may or may not have received the evidence, so check this dispute in Stripe before trying again.",
      status: 500,
    };
  }
}
