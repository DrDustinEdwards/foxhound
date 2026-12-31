// "Draft response" on the dispute page: the same grounded draft intake writes, run again for a dispute that arrived
// without one. It only fills evidence fields that are empty, here and at Stripe, so nothing the merchant wrote is ever
// replaced.

import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";

import { logEvent } from "@dustinedwards/site-runtime/log";
import { billingInvoices, disputes, getDb } from "~/db";
import { invoiceDueAt, readOverdueInvoice } from "~/lib/billing/overdue";
import { hasNarrative } from "~/lib/disputes/detail";
import { RESOLVED_DISPUTE_STATES } from "~/lib/disputes/labels";
import { getDisputeDetail, saveDisputeDraft } from "~/lib/disputes/queries.server";
import { readDisputeIntake } from "./context.server";

export interface RedraftDispute {
  id: string;
  stripeDisputeId: string;
  stripeChargeId: string;
  stripeCustomerId: string | null;
  stripePaymentIntentId: string | null;
  stripeConnectionId: string | null;
  amountCents: number;
  currency: string;
  reason: string;
  createdAt: Date;
}

export type RedraftResult =
  | "drafted"
  | "nothing_new"
  | "no_connection"
  | "changed"
  | "bill_overdue";

/** The drafted fields that would land: each one whose saved value is missing or blank. Pure. */
export function emptyFieldFills(
  drafted: { fieldName: string; fieldValue: string }[],
  existing: { fieldName: string; fieldValue: string | null }[],
): { fieldName: string; fieldValue: string }[] {
  const filled = new Set(
    existing.filter((e) => (e.fieldValue ?? "").trim() !== "").map((e) => e.fieldName),
  );
  return drafted.filter((f) => f.fieldValue.trim() !== "" && !filled.has(f.fieldName));
}

export async function redraftDisputeEvidence(
  env: Env,
  accountId: string,
  dispute: RedraftDispute,
  existing: { id: string; fieldName: string; fieldValue: string; fromStripe: boolean }[],
  now: Date,
): Promise<RedraftResult> {
  if (!dispute.stripeConnectionId) return "no_connection";
  if (await readOverdueInvoice(getDb(env), accountId, dispute.createdAt)) return "bill_overdue";
  const { evidence: drafted } = await readDisputeIntake(env, {
    accountId,
    connectionId: dispute.stripeConnectionId,
    stripeDisputeId: dispute.stripeDisputeId,
    chargeId: dispute.stripeChargeId,
    paymentIntentId: dispute.stripePaymentIntentId,
    customerId: dispute.stripeCustomerId,
    amountCents: dispute.amountCents,
    currency: dispute.currency,
    reason: dispute.reason,
    createdAt: dispute.createdAt,
  });
  const fills = emptyFieldFills(drafted, existing);
  if (fills.length === 0) return "nothing_new";
  const written = await saveDisputeDraft(getDb(env), accountId, dispute.id, existing, fills, now);
  return written ? "drafted" : "changed";
}

/**
 * A fee invoice was paid or voided: draft the open disputes that arrived while it was overdue. Never throws; one that fails keeps
 * its "Draft response" button, and auto-submit drafts it before submitting.
 */
export async function draftDisputesHeldFor(
  env: Env,
  accountId: string,
  billingInvoiceId: string,
  now: Date,
): Promise<void> {
  try {
    const db = getDb(env);
    const held = await db
      .select({ id: disputes.id })
      .from(disputes)
      .innerJoin(billingInvoices, eq(billingInvoices.id, billingInvoiceId))
      .where(
        and(
          eq(disputes.accountId, accountId),
          inArray(disputes.status, ["needs_response", "warning_needs_response"]),
          // A dispute accepted or lost can keep the status it had while open.
          notInArray(disputes.state, [...RESOLVED_DISPUTE_STATES]),
          isNull(disputes.submittedAt),
          sql`${disputes.createdAt} > ${invoiceDueAt()}`,
          sql`coalesce(${disputes.evidenceDeadline} > ${now.getTime()}, 1)`,
        ),
      );
    // At once, not in turn: Stripe is waiting on the webhook that calls this.
    const drafts = await Promise.allSettled(
      held.map(async ({ id }) => {
        const detail = await getDisputeDetail(db, accountId, id);
        if (!detail || detail.approval || hasNarrative(detail.evidence)) return;
        await redraftDisputeEvidence(env, accountId, detail.dispute, detail.evidence, now);
      }),
    );
    for (const draft of drafts) if (draft.status === "rejected") throw draft.reason;
  } catch (err) {
    logEvent("held_dispute_draft_failed", { error: err }, { level: "error" });
  }
}
