// What Foxhound knows about one Stripe object, for the app's panels in the Stripe Dashboard: the home view's figures,
// an invoice's recovery, a customer's recoveries and disputes, a payment's recovery and disputes, and one dispute's
// evidence for review. Every read is scoped to the Stripe connection the signed caller resolves to (PanelScope), so
// an object id from the body can only ever name that connection's own rows: a Foxhound account can hold several
// Stripe connections, and a Stripe user of one must not read another's.

import { inList } from "@dustinedwards/site-runtime/d1";
import { and, desc, eq, gte, isNull, or, sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { disputes, failedPayments, recoveredPayments, stripeConnections, type Db } from "~/db";
import { byAccountActive, countRows } from "~/db/scope";
import { startOfUtcMonthMs } from "~/lib/billing/preview.server";
import { disputesDueSoonWhere, openDisputesWhere } from "~/lib/dashboard/console.server";
import { recoveryFunnel } from "~/lib/dashboard/stats.server";
import { canApproveDispute, hashEvidence, waitsOnBank } from "~/lib/disputes/approval";
import { NARRATIVE_FIELD, evidenceFieldLabel, evidenceFieldText } from "~/lib/disputes/detail";
import { EVIDENCE_FILE_FIELD, fileNameFromPath } from "~/lib/disputes/evidence-files";
import {
  ANSWERED_IN_STRIPE_LABEL,
  DISPUTE_DETAILS_NOT_KEPT_LINE,
  DISPUTE_STATE_LABELS,
  disputeDetailsNotKept,
} from "~/lib/disputes/labels";
import { getDisputeDetail, type DisputeDetail } from "~/lib/disputes/queries.server";
import { groupSumByCurrency } from "~/lib/money/totals";
import { openPath } from "~/lib/nav/open-path";
import { latestCleanClick } from "~/lib/recovery/attribution";
import { FAILED_PAYMENT_STATUS_LABELS, NOT_EMAILED_STATUS_LABEL } from "~/lib/recovery/labels";
import { heldReason } from "~/lib/recovery/held-reason.server";
import { readRecoverySwitch } from "~/lib/settings/queries.server";
import { stepResultWords } from "~/lib/recovery/payment-detail";
import { paymentKindLabel } from "~/lib/recovery/payment-kind";
import { listStepsForFailedPayments } from "~/lib/recovery/step-queries.server";
import { EMAIL_COVERED, stepTookEffect, NO_EFFECT_RESULTS } from "~/lib/recovery/step-state";
import {
  type DisputeState,
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_UNRECOVERED,
  FAILED_PAYMENT_STATUS_WAITING,
  PANEL_ROWS,
} from "~/lib/constants";

import type { RecoveryStepRow } from "~/lib/recovery/queries.server";

import type {
  PanelDispute,
  PanelDisputeReview,
  PanelPayment,
  PanelRecovery,
  PanelStep,
  PanelSummary,
} from "./panel-types";

const iso = (at: Date | null) => (at ? at.toISOString() : null);

/** Whose rows a caller reads: one Stripe connection on the Foxhound account that holds it, or with no connection the
 *  whole account (a helpdesk the owner connected, integrations/customer.server.ts). */
export interface PanelScope {
  accountId: string;
  connectionId: string | null;
  /** True when this is the only connection the account has ever had. A row with no connection on record can then
   *  only be this connection's. With more than one it could be any of theirs, so no app caller is shown it. */
  sole: boolean;
}

/** The scope of a resolved connection (resolveConnection). */
export async function panelScope(
  db: Db,
  resolved: { accountId: string; connectionId: string },
): Promise<PanelScope> {
  const connections = await countRows(
    db,
    stripeConnections,
    eq(stripeConnections.accountId, resolved.accountId),
  );
  return { ...resolved, sole: connections === 1 };
}

/** Whether a row recorded against `connectionId` is the scope's to read. */
const inScope = (scope: PanelScope, connectionId: string | null) =>
  scope.connectionId === null ||
  connectionId === scope.connectionId ||
  (connectionId === null && scope.sole);

/** inScope as a condition on a table's stripe_connection_id column. */
const ofConnection = (column: SQLiteColumn, scope: PanelScope): SQL | undefined =>
  scope.connectionId === null
    ? undefined
    : scope.sole
      ? or(eq(column, scope.connectionId), isNull(column))!
      : eq(column, scope.connectionId);

const scopedFailures = (scope: PanelScope, ...where: SQL[]) =>
  and(
    byAccountActive(failedPayments.accountId, failedPayments.deletedAt, scope.accountId),
    ofConnection(failedPayments.stripeConnectionId, scope),
    ...where,
  );

/** The home view's figures for the caller's connection, by the console's own rules: the recovery rate is
 *  recoveryFunnel's, the dispute counts openDisputesWhere and disputesDueSoonWhere. Money is one entry per currency. */
export async function summaryFigures(
  db: Db,
  scope: PanelScope,
  nowMs: number,
): Promise<Omit<PanelSummary, "livemode" | "recoveryOff" | "disputesDueSoonHours">> {
  const { accountId } = scope;
  const [failures, recoveredThisMonth, openDisputeCount, disputesDueSoonCount] = await Promise.all([
    db
      .select({
        status: failedPayments.status,
        isRenewalNoise: failedPayments.isRenewalNoise,
        cents: failedPayments.amountCents,
        currency: failedPayments.currency,
      })
      .from(failedPayments)
      .where(scopedFailures(scope)),
    db
      .select({ cents: recoveredPayments.amountCents, currency: recoveredPayments.currency })
      .from(recoveredPayments)
      .innerJoin(failedPayments, eq(failedPayments.id, recoveredPayments.failedPaymentId))
      .where(
        and(
          byAccountActive(recoveredPayments.accountId, recoveredPayments.deletedAt, accountId),
          gte(recoveredPayments.recoveredAt, new Date(startOfUtcMonthMs(nowMs))),
          ofConnection(failedPayments.stripeConnectionId, scope),
        ),
      ),
    countRows(
      db,
      disputes,
      and(openDisputesWhere(accountId), ofConnection(disputes.stripeConnectionId, scope)),
    ),
    countRows(
      db,
      disputes,
      and(disputesDueSoonWhere(accountId, nowMs), ofConnection(disputes.stripeConnectionId, scope)),
    ),
  ]);
  const active = failures.filter((f) => f.status === "active" && !f.isRenewalNoise);
  return {
    recoveredThisMonth: groupSumByCurrency(recoveredThisMonth),
    recoveryRatePct: recoveryFunnel(failures).recoveryRatePct,
    atRisk: groupSumByCurrency(active),
    activeSequenceCount: active.length,
    openDisputeCount,
    disputesDueSoonCount,
  };
}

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
  // Only a declined card reads Declined; any other retry result is in the payment page's words.
  else if (r === "retry_card_declined") outcome = "Declined";
  else if (r.startsWith("retry_")) outcome = stepResultWords(r, true);
  // Asked for in another payment's email, whose clicks are on this step too.
  else if (r === EMAIL_COVERED)
    outcome = latestCleanClick(s) ? "Clicked" : "Sent with another payment";
  else if (NO_EFFECT_RESULTS.includes(r)) outcome = label === "Email" ? "Not sent" : "Skipped";
  else if (r.startsWith("email_"))
    outcome = latestCleanClick(s) ? "Clicked" : s.openedAt || s.clickedAt ? "Opened" : "Sent";
  return { label, at, outcome };
}

async function recoveriesWhere(
  db: Db,
  scope: PanelScope,
  match: SQL,
  limit: number,
): Promise<PanelRecovery[]> {
  const { accountId } = scope;
  const rows = await db
    .select({
      id: failedPayments.id,
      invoiceId: failedPayments.stripeInvoiceId,
      kind: failedPayments.kind,
      stripePaymentLinkId: failedPayments.stripePaymentLinkId,
      customerEmail: failedPayments.customerEmail,
      status: failedPayments.status,
      amountCents: failedPayments.amountCents,
      currency: failedPayments.currency,
      detectedAt: failedPayments.detectedAt,
    })
    .from(failedPayments)
    .where(scopedFailures(scope, match))
    .orderBy(desc(failedPayments.detectedAt))
    .limit(limit);
  const ids = rows.map((r) => r.id);
  const [{ neverOn }, steps, recovered] = await Promise.all([
    readRecoverySwitch(db, accountId),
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
    const held = heldReason(r, own, neverOn) !== null;
    // Nothing is scheduled until recovery is on, so a held payment shows no step still to come.
    const shown = held ? own.filter((s) => s.executedAt !== null || s.result !== null) : own;
    const waiting = shown
      .filter((s) => s.executedAt === null)
      .map((s) => s.scheduledAt.getTime())
      .sort((a, b) => a - b);
    return {
      id: r.id,
      invoiceId: r.invoiceId,
      kind: r.kind,
      kindLabel: paymentKindLabel(r),
      hasCustomerEmail: r.customerEmail !== "",
      status: r.status,
      // A payment held back on purpose reads as that, not as "Failed" (held-reason.server.ts heldReason).
      statusLabel:
        held && r.status === FAILED_PAYMENT_STATUS_UNRECOVERED
          ? NOT_EMAILED_STATUS_LABEL
          : held
            ? FAILED_PAYMENT_STATUS_LABELS[FAILED_PAYMENT_STATUS_WAITING]!
            : (FAILED_PAYMENT_STATUS_LABELS[r.status] ?? r.status),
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
      steps: shown
        .map((s) => panelStep(s, r.status === "active"))
        .sort((a, b) => a.at.localeCompare(b.at)),
    };
  });
}

/** An invoice's recovery, its newest when Foxhound worked it more than once; null when Foxhound never saw it fail. */
export async function invoicePanel(
  db: Db,
  scope: PanelScope,
  invoiceId: string,
): Promise<PanelRecovery | null> {
  const [recovery] = await recoveriesWhere(
    db,
    scope,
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
  submittedAt: disputes.submittedAt,
  stripeSubmissionCount: disputes.stripeSubmissionCount,
};

/** A dispute row of `accountId` as a panel lists it. */
function panelDispute(
  accountId: string,
  d: Pick<typeof disputes.$inferSelect, keyof typeof panelDisputeColumns>,
): PanelDispute {
  const answered = waitsOnBank(d);
  return {
    id: d.id,
    state: d.state,
    stateLabel: answered
      ? ANSWERED_IN_STRIPE_LABEL
      : (DISPUTE_STATE_LABELS[d.state as DisputeState] ?? d.state),
    amountCents: d.amountCents,
    currency: d.currency,
    reason: d.reason,
    evidenceDeadline: answered ? null : iso(d.evidenceDeadline),
    path: openPath(accountId, `/disputes/${d.id}`),
  };
}

async function disputesWhere(db: Db, scope: PanelScope, match: SQL): Promise<PanelDispute[]> {
  const rows = await db
    .select(panelDisputeColumns)
    .from(disputes)
    .where(
      and(
        eq(disputes.accountId, scope.accountId),
        ofConnection(disputes.stripeConnectionId, scope),
        match,
      ),
    )
    .orderBy(desc(disputes.createdAt))
    .limit(PANEL_ROWS);
  return rows.map((d) => panelDispute(scope.accountId, d));
}

/** A customer's recoveries and disputes, newest first, at most PANEL_ROWS of each. */
export async function customerPanel(
  db: Db,
  scope: PanelScope,
  customerId: string,
): Promise<{ recoveries: PanelRecovery[]; disputes: PanelDispute[] }> {
  const [recoveries, found] = await Promise.all([
    recoveriesWhere(db, scope, eq(failedPayments.stripeCustomerId, customerId), PANEL_ROWS),
    disputesWhere(db, scope, eq(disputes.stripeCustomerId, customerId)),
  ]);
  return { recoveries, disputes: found };
}

/** The same for whoever has this lowercase email address, across the whole account. */
export async function emailPanel(
  db: Db,
  accountId: string,
  email: string,
): Promise<{ recoveries: PanelRecovery[]; disputes: PanelDispute[] }> {
  const scope: PanelScope = { accountId, connectionId: null, sole: false };
  const has = (column: SQLiteColumn) => eq(sql`lower(${column})`, email);
  const [recoveries, found] = await Promise.all([
    recoveriesWhere(db, scope, has(failedPayments.customerEmail), PANEL_ROWS),
    disputesWhere(db, scope, has(disputes.customerEmail)),
  ]);
  return { recoveries, disputes: found };
}

/** How many of this address's payments are being recovered and disputes are open, counting past what a panel lists.
 *  A payment held because recovery was never on is not being recovered. */
export async function emailCounts(db: Db, accountId: string, email: string) {
  const scope: PanelScope = { accountId, connectionId: null, sole: false };
  const has = (column: SQLiteColumn) => eq(sql`lower(${column})`, email);
  const [{ neverOn }, active, openDisputes] = await Promise.all([
    readRecoverySwitch(db, accountId),
    countRows(
      db,
      failedPayments,
      and(
        scopedFailures(scope, has(failedPayments.customerEmail)),
        eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE),
      ),
    ),
    countRows(db, disputes, and(openDisputesWhere(accountId), has(disputes.customerEmail))),
  ]);
  return { recoveringPayments: neverOn ? 0 : active, openDisputes };
}

/** What Foxhound knows of the payment Stripe's payment page names: its failed payment (the newest), found by the
 *  PaymentIntent id on the row itself (a one-time payment) or on the row it was paid by (processor_payment_id), and
 *  its disputes, by that payment intent, or by its charge when there is none. */
export async function paymentPanel(
  db: Db,
  scope: PanelScope,
  paymentId: string,
): Promise<PanelPayment> {
  const isIntent = paymentId.startsWith("pi_");
  const column = isIntent ? disputes.stripePaymentIntentId : disputes.stripeChargeId;
  const [recoveries, found] = await Promise.all([
    isIntent
      ? recoveriesWhere(
          db,
          scope,
          or(
            eq(failedPayments.stripeInvoiceId, paymentId),
            eq(failedPayments.processorPaymentId, paymentId),
          )!,
          1,
        )
      : [],
    disputesWhere(db, scope, eq(column, paymentId)),
  ]);
  return { recovery: recoveries[0] ?? null, disputes: found };
}

/** The dispute as the dispute page reads it; null when it is not the caller's connection's. */
export async function scopedDisputeDetail(
  db: Db,
  scope: PanelScope,
  disputeId: string,
): Promise<DisputeDetail | null> {
  const detail = await getDisputeDetail(db, scope.accountId, disputeId);
  return detail && inScope(scope, detail.dispute.stripeConnectionId) ? detail : null;
}

/** One dispute's saved evidence as the owner would approve it; null when the dispute is not the caller's
 *  connection's. */
export async function disputeReview(
  db: Db,
  scope: PanelScope,
  disputeId: string,
  canApprove: boolean,
): Promise<PanelDisputeReview | null> {
  const detail = await scopedDisputeDetail(db, scope, disputeId);
  if (!detail) return null;
  const dispute = panelDispute(scope.accountId, detail.dispute);
  const filled = detail.evidence.filter((e) => e.fieldValue.trim() !== "");
  const approvable =
    !detail.approval &&
    !waitsOnBank(detail.dispute) &&
    canApproveDispute(dispute.state as DisputeState);
  return {
    dispute,
    narrative: disputeDetailsNotKept(detail.dispute, Date.now())
      ? DISPUTE_DETAILS_NOT_KEPT_LINE
      : (filled.find((e) => e.fieldName === NARRATIVE_FIELD)?.fieldValue ?? ""),
    fields: filled
      .filter((e) => e.fieldName !== NARRATIVE_FIELD && e.fieldName !== EVIDENCE_FILE_FIELD)
      .map((e) => ({ label: evidenceFieldLabel(e.fieldName), value: evidenceFieldText(e) })),
    files: filled
      .filter((e) => e.fieldName === EVIDENCE_FILE_FIELD)
      .map((e) => fileNameFromPath(e.fieldValue)),
    evidenceHash: await hashEvidence(detail.evidence),
    approvable,
    canApprove: approvable && canApprove,
  };
}
