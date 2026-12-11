// What Foxhound knows about one Stripe object, for the app's detail panels in the Stripe Dashboard: an invoice's
// recovery, a customer's recoveries and disputes, a payment's recovery and disputes, and one dispute's evidence for
// review. Every read is scoped to the Foxhound account the signed caller
// is linked to, so an object id from the body can only ever name that account's own rows.

import { inList } from "@dustinedwards/site-runtime/d1";
import { and, desc, eq, isNull, or, type SQL } from "drizzle-orm";

import { disputes, failedPayments, recoveredPayments, type Db } from "~/db";
import { canApproveDispute } from "~/lib/disputes/approval";
import { NARRATIVE_FIELD, evidenceFieldLabel } from "~/lib/disputes/detail";
import { EVIDENCE_FILE_FIELD, fileNameFromPath } from "~/lib/disputes/evidence-files";
import { DISPUTE_STATE_LABELS } from "~/lib/disputes/labels";
import { getDisputeDetail } from "~/lib/disputes/queries.server";
import { openPath } from "~/lib/nav/open-path";
import { FAILED_PAYMENT_STATUS_LABELS } from "~/lib/recovery/labels";
import { paymentKindLabel } from "~/lib/recovery/payment-kind";
import { listStepsForFailedPayments } from "~/lib/recovery/step-queries.server";
import { stepTookEffect, NO_EFFECT_RESULTS } from "~/lib/recovery/step-state";
import type { DisputeState } from "~/lib/constants";

import type { RecoveryStepRow } from "~/lib/recovery/queries.server";

import type {
  PanelDispute,
  PanelDisputeReview,
  PanelPayment,
  PanelRecovery,
  PanelStep,
} from "./panel-types";

/** How many of a customer's recoveries and disputes a panel lists, newest first. */
const PANEL_ROWS = 10;

const iso = (at: Date | null) => (at ? at.toISOString() : null);

/** A step as the panel lists it: retries and emails by what happened, and one that has not run as scheduled while
 *  the payment is still open (`open`) and as not needed once it is settled. A click the scanner check doubted reads
 *  as an open. */
export function panelStep(s: RecoveryStepRow, open: boolean): PanelStep {
  const label = s.stepType.startsWith("retry_")
    ? "Card retry"
    : s.stepType === "card_update"
      ? "Card updated"
      : "Email";
  const at = (s.executedAt ?? s.scheduledAt).toISOString();
  const r = s.result ?? "";
  if (s.executedAt === null) {
    return {
      label,
      at,
      outcome: r === "cancelled" ? "Canceled" : open ? "Scheduled" : "Not needed",
    };
  }
  let outcome = "Done";
  if (r === "retry_succeeded") outcome = "Paid";
  else if (r.startsWith("retry_skipped_")) outcome = "Skipped";
  else if (r.startsWith("retry_")) outcome = "Declined";
  else if (NO_EFFECT_RESULTS.includes(r)) outcome = label === "Email" ? "Not sent" : "Skipped";
  else if (r.startsWith("email_"))
    outcome =
      s.clickedAt && !s.clickSuspectReason
        ? "Clicked"
        : s.openedAt || s.clickedAt
          ? "Opened"
          : "Sent";
  return { label, at, outcome };
}

async function recoveriesWhere(
  db: Db,
  accountId: string,
  match: SQL,
  limit: number,
): Promise<PanelRecovery[]> {
  const rows = await db
    .select({
      id: failedPayments.id,
      invoiceId: failedPayments.stripeInvoiceId,
      kind: failedPayments.kind,
      customerEmail: failedPayments.customerEmail,
      status: failedPayments.status,
      amountCents: failedPayments.amountCents,
      currency: failedPayments.currency,
      detectedAt: failedPayments.detectedAt,
    })
    .from(failedPayments)
    .where(and(eq(failedPayments.accountId, accountId), isNull(failedPayments.deletedAt), match))
    .orderBy(desc(failedPayments.detectedAt))
    .limit(limit);
  const ids = rows.map((r) => r.id);
  const [steps, recovered] = await Promise.all([
    listStepsForFailedPayments(db, accountId, ids),
    ids.length === 0
      ? []
      : db
          .select({
            failedPaymentId: recoveredPayments.failedPaymentId,
            cents: recoveredPayments.amountCents,
            at: recoveredPayments.recoveredAt,
          })
          .from(recoveredPayments)
          .where(
            and(
              eq(recoveredPayments.accountId, accountId),
              inList(recoveredPayments.failedPaymentId, ids),
            ),
          )
          .orderBy(recoveredPayments.recoveredAt),
  ]);
  return rows.map((r) => {
    const own = steps.filter((s) => s.failedPaymentId === r.id);
    // The first recovery is the one that paid the invoice.
    const paid = recovered.find((p) => p.failedPaymentId === r.id);
    const waiting = own
      .filter((s) => s.executedAt === null)
      .map((s) => s.scheduledAt.getTime())
      .sort((a, b) => a - b);
    return {
      id: r.id,
      invoiceId: r.invoiceId,
      kind: r.kind,
      kindLabel: paymentKindLabel(r.kind),
      hasCustomerEmail: r.customerEmail !== "",
      status: r.status,
      statusLabel: FAILED_PAYMENT_STATUS_LABELS[r.status] ?? r.status,
      amountCents: r.amountCents,
      currency: r.currency,
      detectedAt: r.detectedAt.toISOString(),
      stepsSent: own.filter(stepTookEffect).length,
      stepsTotal: own.length,
      nextStepAt:
        r.status === "active" && waiting.length > 0 ? new Date(waiting[0]!).toISOString() : null,
      recoveredCents: paid?.cents ?? null,
      recoveredAt: iso(paid?.at ?? null),
      path: openPath(accountId, `/recovery/payments/${r.id}`),
      steps: own
        .map((s) => panelStep(s, r.status === "active"))
        .sort((a, b) => a.at.localeCompare(b.at)),
    };
  });
}

/** An invoice's recovery, its newest when Foxhound worked it more than once; null when Foxhound never saw it fail. */
export async function invoicePanel(
  db: Db,
  accountId: string,
  invoiceId: string,
): Promise<PanelRecovery | null> {
  const [recovery] = await recoveriesWhere(
    db,
    accountId,
    eq(failedPayments.stripeInvoiceId, invoiceId),
    1,
  );
  return recovery ?? null;
}

const panelDisputeColumns = {
  id: disputes.id,
  state: disputes.state,
  amountCents: disputes.amountCents,
  currency: disputes.currency,
  reason: disputes.reason,
  evidenceDeadline: disputes.evidenceDeadline,
};

/** A dispute row of `accountId` as a panel lists it. */
function panelDispute(
  accountId: string,
  d: Pick<typeof disputes.$inferSelect, keyof typeof panelDisputeColumns>,
): PanelDispute {
  return {
    id: d.id,
    state: d.state,
    stateLabel: DISPUTE_STATE_LABELS[d.state as DisputeState] ?? d.state,
    amountCents: d.amountCents,
    currency: d.currency,
    reason: d.reason,
    evidenceDeadline: iso(d.evidenceDeadline),
    path: openPath(accountId, `/disputes/${d.id}`),
  };
}

async function disputesWhere(db: Db, accountId: string, match: SQL): Promise<PanelDispute[]> {
  const rows = await db
    .select(panelDisputeColumns)
    .from(disputes)
    .where(and(eq(disputes.accountId, accountId), match))
    .orderBy(desc(disputes.createdAt))
    .limit(PANEL_ROWS);
  return rows.map((d) => panelDispute(accountId, d));
}

/** A customer's recoveries and disputes, newest first, at most PANEL_ROWS of each. */
export async function customerPanel(
  db: Db,
  accountId: string,
  customerId: string,
): Promise<{ recoveries: PanelRecovery[]; disputes: PanelDispute[] }> {
  const [recoveries, found] = await Promise.all([
    recoveriesWhere(db, accountId, eq(failedPayments.stripeCustomerId, customerId), PANEL_ROWS),
    disputesWhere(db, accountId, eq(disputes.stripeCustomerId, customerId)),
  ]);
  return { recoveries, disputes: found };
}

/** What Foxhound knows of the payment Stripe's payment page names: its failed payment (the newest), found by the
 *  PaymentIntent id on the row itself (a one-time payment) or on the row it was paid by (processor_payment_id), and
 *  its disputes, by that payment intent, or by its charge when there is none. */
export async function paymentPanel(
  db: Db,
  accountId: string,
  paymentId: string,
): Promise<PanelPayment> {
  const isIntent = paymentId.startsWith("pi_");
  const column = isIntent ? disputes.stripePaymentIntentId : disputes.stripeChargeId;
  const [recoveries, found] = await Promise.all([
    isIntent
      ? recoveriesWhere(
          db,
          accountId,
          or(
            eq(failedPayments.stripeInvoiceId, paymentId),
            eq(failedPayments.processorPaymentId, paymentId),
          )!,
          1,
        )
      : [],
    disputesWhere(db, accountId, eq(column, paymentId)),
  ]);
  return { recovery: recoveries[0] ?? null, disputes: found };
}

/** One dispute's saved evidence as the owner would approve it; null when the dispute is not this account's. */
export async function disputeReview(
  db: Db,
  accountId: string,
  disputeId: string,
  canApprove: boolean,
): Promise<PanelDisputeReview | null> {
  const detail = await getDisputeDetail(db, accountId, disputeId);
  if (!detail) return null;
  const dispute = panelDispute(accountId, detail.dispute);
  const filled = detail.evidence.filter((e) => e.fieldValue.trim() !== "");
  const approvable = !detail.approval && canApproveDispute(dispute.state as DisputeState);
  return {
    dispute,
    narrative: filled.find((e) => e.fieldName === NARRATIVE_FIELD)?.fieldValue ?? "",
    fields: filled
      .filter((e) => e.fieldName !== NARRATIVE_FIELD && e.fieldName !== EVIDENCE_FILE_FIELD)
      .map((e) => ({ label: evidenceFieldLabel(e.fieldName), value: e.fieldValue })),
    files: filled
      .filter((e) => e.fieldName === EVIDENCE_FILE_FIELD)
      .map((e) => fileNameFromPath(e.fieldValue)),
    approvable,
    canApprove: approvable && canApprove,
  };
}
