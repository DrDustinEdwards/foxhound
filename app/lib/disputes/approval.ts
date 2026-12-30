import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
import type { DisputeState } from "~/lib/constants";
import type { DisputeSubmissionResult, DisputeSubmitter } from "~/lib/disputes/submission";

// Dispute approve-and-submit rules. A win Foxhound never submitted has no submitted_at and is never billed.
// Client-safe; the SQL builders are approval.server.ts.

/** The states a dispute can no longer be approved from: no re-approval, no reopen. */
export const SUBMITTED_OR_RESOLVED: readonly DisputeState[] = [
  "submitted",
  "resolved_won",
  "resolved_lost",
  "inquiry_closed",
];

export function canApproveDispute(state: DisputeState): boolean {
  return !(SUBMITTED_OR_RESOLVED as readonly string[]).includes(state);
}

/** Stripe holds a response the merchant sent there, so submittedAt stays null. */
export const answeredInStripe = (d: {
  submittedAt: Date | null;
  stripeSubmissionCount: number | null;
}): boolean => d.submittedAt === null && (d.stripeSubmissionCount ?? 0) > 0;

/** Answered there and not decided yet: nothing is due, though Foxhound's own state still reads as waiting. */
export const waitsOnBank = (d: Parameters<typeof answeredInStripe>[0] & { state: string }) =>
  answeredInStripe(d) && canApproveDispute(d.state as DisputeState);

/**
 * SHA-256 hex of the evidence fields, proving which version was approved. Sorted by code unit, not localeCompare,
 * so it is the same on every runtime and locale; JSON pairs, so no value can make two field sets read as one.
 */
export async function hashEvidence(
  fields: { fieldName: string; fieldValue: string }[],
): Promise<string> {
  const pairs = fields
    .map((f) => [f.fieldName, f.fieldValue] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return sha256Hex(JSON.stringify(pairs));
}

/**
 * Outcome of the pre-submit durable write (Phase A):
 *  - `created`: a fresh pending approval row was written.
 *  - `resume`: a pending (unconfirmed) approval row already exists, from a failed
 *     attempt or a concurrent request; Stripe is read before submitting again.
 *  - `already_submitted`: a CONFIRMED submission already exists; reject.
 */
export type PendingApprovalOutcome = "created" | "resume" | "already_submitted";

export interface ApproveAndSubmitDeps {
  /**
   * Phase A: write the durable pending-approval record BEFORE the Stripe call
   * (buildPendingApprovalBatch), reporting whether it was created, is being
   * resumed, or is already a confirmed submission.
   */
  writePendingApproval: () => Promise<PendingApprovalOutcome>;
  /**
   * Who submitted what Stripe already holds for this dispute, or null. Read only on `resume`: a prior run or a
   * concurrent request may have submitted already, and a second `submit: true` is refused by Stripe.
   */
  submitterAtStripe: () => Promise<DisputeSubmitter | null>;
  /** Phase B: submit the merchant-approved evidence to Stripe. */
  submit: () => Promise<DisputeSubmissionResult>;
  /** Drop the pending record after a certain refusal, so the merchant can fix the evidence and approve again. */
  releaseApproval: () => Promise<void>;
  /** Phase C: mark it submitted. Reached ONLY after Stripe accepted; a throw here propagates to the caller. */
  confirmSubmission: () => Promise<void>;
}

export type ApproveAndSubmitResult = { status: "submitted" } | { status: "error"; message: string };

/**
 * Approve-and-submit in three ordered phases. The record is written before
 * Stripe, so Stripe never holds a submission with no record on our side; the
 * `submitted` marker is written only after Stripe accepts, so billing counts a
 * dispute as Foxhound-submitted only when Stripe took the evidence.
 */
export async function approveAndSubmit(
  deps: ApproveAndSubmitDeps,
): Promise<ApproveAndSubmitResult> {
  const pending = await deps.writePendingApproval();
  if (pending === "already_submitted") {
    return { status: "error", message: "This dispute has already been submitted." };
  }
  const submitter = pending === "resume" ? await deps.submitterAtStripe() : null;
  // The approval stays until Stripe's webhook says so too, so every try until then reads Stripe first.
  if (submitter === "elsewhere") {
    return { status: "error", message: "A response was already submitted in Stripe." };
  }
  if (!submitter) {
    const submission = await deps.submit();
    if (!submission.ok) {
      if (submission.refused) await deps.releaseApproval();
      return {
        status: "error",
        message: submission.refused
          ? `Nothing was submitted. ${submission.error}`
          : `Stripe did not confirm the submission: ${submission.error}`,
      };
    }
  }
  await deps.confirmSubmission();
  return { status: "submitted" };
}

/**
 * How long before its evidence deadline an unsubmitted dispute is submitted
 * automatically, for an account that turned auto-submit on. Declared here, with
 * the approval rules, so the cron that acts on it and the agent read that
 * reports it cannot disagree.
 */
export const DISPUTE_AUTO_SUBMIT_HOURS = 24;

export const NO_DISPUTE_CONNECTION = "No connected Stripe account for this dispute.";

/** The approver read other evidence than is saved now: Stripe takes a response once, so nothing is sent. */
export const EVIDENCE_CHANGED =
  "The evidence changed after you opened it, so nothing was submitted. Open the dispute again, read it, and then submit.";

/** Why Foxhound neither drafts nor submits a dispute opened while the merchant's bill was overdue (billing/overdue.ts). */
export const DISPUTE_BILL_OVERDUE =
  "Your Foxhound bill is overdue, so Foxhound is not working on this dispute. Pay the bill to restart, or respond in Stripe before the deadline.";
