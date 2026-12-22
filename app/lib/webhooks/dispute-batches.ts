import { and, eq, isNull, notInArray } from "drizzle-orm";

import type { Db, MoneyWriteBatch } from "~/db";
import { disputeEvidence, disputes, failedPayments, recoveredPayments } from "~/db";
import type { ResolvedDisputeCap } from "~/lib/billing/dispute-cap";
import { disputeFeeCents, feeForCurrency } from "~/lib/billing/fees";
import type { DisputeState } from "~/lib/constants";
import type { EvidenceField } from "~/lib/disputes/stripe-dispute";
import type { DisputeContextColumns } from "~/lib/disputes/triage";

import { buildWebhookClaim, type WebhookClaimInput } from "./batches";

/** The conditional disputed_at stamp the billable predicate reads: a replay or second dispute event is a no-op. */
function buildDisputedAtStamp(db: Db, accountId: string, failedPaymentId: string, at: Date) {
  return [
    // Order-independent half (as refund_signal_at): a dispute landing BEFORE the recovery row is read by buildRecoveryBatch.
    db
      .update(failedPayments)
      .set({ disputeSignalAt: at })
      .where(
        and(
          eq(failedPayments.id, failedPaymentId),
          eq(failedPayments.accountId, accountId),
          isNull(failedPayments.disputeSignalAt),
        ),
      ),
    db
      .update(recoveredPayments)
      .set({ disputedAt: at })
      .where(
        and(
          eq(recoveredPayments.failedPaymentId, failedPaymentId),
          eq(recoveredPayments.accountId, accountId),
          isNull(recoveredPayments.disputedAt),
        ),
      ),
  ] as const;
}

export interface DisputeIntakeInput {
  claim: WebhookClaimInput;
  disputeId: string;
  accountId: string;
  stripeConnectionId: string;
  stripeDisputeId: string;
  stripeChargeId: string;
  stripePaymentIntentId: string | null;
  stripeCustomerId: string | null;
  customerEmail: string | null;
  customerName: string | null;
  amountCents: number;
  currency: string;
  reason: string;
  status: string;
  evidenceDeadline: Date | null;
  createdAt: Date;
  /** The failed_payments row this charge recovered from, if one resolved: its recovered_payments row is stamped disputed_at in the same batch, so billing excludes it at once. */
  linkedFailedPaymentId: string | null;
  /** AI-drafted evidence, grounded only in real records (app/lib/disputes/evidence.ts). */
  evidence: EvidenceField[];
  /** What the dispute already held at Stripe. */
  stagedEvidence: EvidenceField[];
  /** Absent on a caller that read nothing. */
  contextColumns?: DisputeContextColumns;
}

/** charge.dispute.created: claim + the disputes row (pending_review) + the drafted evidence rows + the disputed_at stamp when the charge resolves to a known recovery. */
export function buildDisputeIntakeBatch(db: Db, input: DisputeIntakeInput): MoneyWriteBatch {
  const claim = buildWebhookClaim(db, input.claim);
  const disputeInsert = db.insert(disputes).values({
    id: input.disputeId,
    accountId: input.accountId,
    stripeDisputeId: input.stripeDisputeId,
    stripeChargeId: input.stripeChargeId,
    stripePaymentIntentId: input.stripePaymentIntentId,
    stripeCustomerId: input.stripeCustomerId,
    customerEmail: input.customerEmail,
    customerName: input.customerName,
    amountCents: input.amountCents,
    currency: input.currency,
    reason: input.reason,
    status: input.status,
    evidenceDeadline: input.evidenceDeadline,
    createdAt: input.createdAt,
    stripeConnectionId: input.stripeConnectionId,
    // A dispute Stripe already closed is born resolved, never left awaiting review or picked up by auto-submit.
    ...(input.status === "won" || input.status === "lost"
      ? {
          state: input.status === "won" ? ("resolved_won" as const) : ("resolved_lost" as const),
          resolvedAt: input.claim.receivedAt,
        }
      : { state: "pending_review" as const }),
    ...input.contextColumns,
  });
  const evidenceInserts = [
    ...input.stagedEvidence.map((field) => ({ ...field, fromStripe: true })),
    ...input.evidence.map((field) => ({ ...field, fromStripe: false })),
  ].map((field) =>
    db.insert(disputeEvidence).values({
      id: crypto.randomUUID(),
      disputeId: input.disputeId,
      accountId: input.accountId,
      ...field,
      createdAt: input.createdAt,
    }),
  );
  const stamp = input.linkedFailedPaymentId
    ? buildDisputedAtStamp(db, input.accountId, input.linkedFailedPaymentId, input.createdAt)
    : [];
  return [claim, disputeInsert, ...evidenceInserts, ...stamp];
}

const WON_OR_LOST: DisputeState[] = ["resolved_won", "resolved_lost"];

export interface DisputeResolutionInput {
  claim: WebhookClaimInput;
  /** Pinned in the UPDATE's WHERE so tenant isolation is the database's: a foreign accountId matches zero rows. */
  accountId: string;
  stripeDisputeId: string;
  won: boolean;
  /** The disputed amount, read from the existing dispute row (the fee base). */
  amountCents: number;
  currency: string;
  /** The USD 500 cap in THIS dispute's currency, converted at resolution. Null when the quote failed: no fee is snapshotted. */
  cap: ResolvedDisputeCap | null;
  /** Why the cap could not be resolved, so the unbilled state has a stated reason. */
  capError: string | null;
  /** Whether Foxhound drafted AND submitted the evidence (disputes.submitted_at set). A win it did not submit is never billable (PRICING.md rev 3), so no fee is snapshotted. */
  foxhoundSubmitted: boolean;
  resolvedAt: Date;
}

/** charge.dispute.closed: claim + resolve, conditional on the dispute not already being resolved (a replay touches zero rows, not a second fee snapshot). */
export function buildDisputeResolutionBatch(
  db: Db,
  input: DisputeResolutionInput,
): MoneyWriteBatch {
  return [buildWebhookClaim(db, input.claim), buildDisputeResolutionUpdate(db, input)];
}

/** The one writer of a dispute's resolved state and fee snapshot; the merchant's Accept (app/lib/disputes/accept.server.ts) uses it as a loss Foxhound did not submit, with no fee. */
export function buildDisputeResolutionUpdate(db: Db, input: Omit<DisputeResolutionInput, "claim">) {
  const billableWin = input.won && input.foxhoundSubmitted;
  return db
    .update(disputes)
    .set({
      state: input.won ? "resolved_won" : "resolved_lost",
      resolvedAt: input.resolvedAt,
      // A failed quote arrives as a null cap: no fee, never the flat 50,000.
      resolvedFeeCents:
        billableWin && input.cap
          ? feeForCurrency(
              disputeFeeCents(input.amountCents, input.cap.capMinorUnits),
              input.currency,
            )
          : null,
      resolvedFeeCurrency: billableWin && input.cap ? input.currency : null,
      resolvedFeeRate: input.cap?.rate ?? null,
      resolvedFeeQuoteId: input.cap?.quoteId ?? null,
      resolvedFeeRateAt: input.cap?.quotedAt ?? null,
      resolvedFeeError: input.capError ?? null,
    })
    .where(
      and(
        eq(disputes.stripeDisputeId, input.stripeDisputeId),
        eq(disputes.accountId, input.accountId),
        notInArray(disputes.state, WON_OR_LOST),
      ),
    );
}
