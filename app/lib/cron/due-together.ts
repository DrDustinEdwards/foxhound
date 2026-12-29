import { formatMoney } from "@dustinedwards/site-runtime/money";
import { escapeHtml } from "@dustinedwards/site-runtime/html";
import { inList } from "@dustinedwards/site-runtime/d1";
import { and, asc, eq, exists, isNull, ne, not, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import { type Db, failedPayments, getDb, recoverySteps } from "~/db";
import { beganWhileOverdue } from "~/lib/billing/overdue";
import { DAY_MS, FAILED_PAYMENT_STATUS_ACTIVE } from "~/lib/constants";
import { ENGAGEMENT_CLICK_PATH } from "~/lib/email/constants";
import { purchaseForEmail } from "~/lib/recovery/email-generation";
import { EMAIL_LISTED } from "~/lib/recovery/schedule";
import { EMAIL_COVERED } from "~/lib/recovery/step-state";

import { type DueTogetherKey, dueTogetherCondition, stepPendingCondition } from "./due-steps";

// One email for everything a customer owes a merchant. The email that comes due first lists the others, and each one's
// own next email, if due within COVER_WINDOW_MS, is recorded as covered instead of sent. Covered and listed rows name
// the carrier (recovery_steps.sent_with_step_id), and its opens and clicks are stamped on all of them.
// Not grouped: one-time payments, revoked authorizations (one note, no reminder) and payments stopped by the
// merchant's overdue Foxhound bill. A merchant's edited email is never covered.

const COVER_WINDOW_MS = 3 * DAY_MS;

export interface AlsoDuePayment {
  failedPaymentId: string;
  invoiceId: string;
  kind: string;
  amountCents: number;
  currency: string;
  purchase: string | null;
  /** Null when none is near enough. */
  coversStepId: string | null;
}

/** Oldest first. */
export async function loadAlsoDue(
  env: Env,
  payment: { accountId: string; failedPaymentId: string; customerEmail: string },
  key: DueTogetherKey,
  now: Date,
): Promise<AlsoDuePayment[]> {
  const db = getDb(env);
  const others = await db
    .select({
      failedPaymentId: failedPayments.id,
      invoiceId: failedPayments.stripeInvoiceId,
      kind: failedPayments.kind,
      amountCents: failedPayments.amountCents,
      currency: failedPayments.currency,
      purchase: failedPayments.planName,
    })
    .from(failedPayments)
    .where(
      and(
        eq(failedPayments.accountId, payment.accountId),
        eq(failedPayments.stripeConnectionId, key.stripeConnectionId),
        eq(failedPayments.stripeCustomerId, key.stripeCustomerId),
        eq(
          sql`lower(trim(${failedPayments.customerEmail}))`,
          payment.customerEmail.trim().toLowerCase(),
        ),
        eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE),
        dueTogetherCondition(),
        not(beganWhileOverdue(failedPayments.accountId, failedPayments.detectedAt)),
        ne(failedPayments.id, payment.failedPaymentId),
        isNull(failedPayments.deletedAt),
      ),
    )
    .orderBy(asc(failedPayments.detectedAt));
  if (others.length === 0) return [];

  const dueAt = sql<number>`coalesce(${recoverySteps.nextRetryAt}, ${recoverySteps.scheduledAt})`;
  const pending = await db
    .select({
      id: recoverySteps.id,
      failedPaymentId: recoverySteps.failedPaymentId,
      customBody: recoverySteps.customBody,
      dueAt,
    })
    .from(recoverySteps)
    .where(
      and(
        inList(
          recoverySteps.failedPaymentId,
          others.map((o) => o.failedPaymentId),
        ),
        sql`substr(${recoverySteps.stepType}, 1, 6) = 'email_'`,
        stepPendingCondition(),
      ),
    )
    .orderBy(asc(dueAt), asc(recoverySteps.stepNumber));
  const next = new Map<string, (typeof pending)[number]>();
  for (const step of pending) {
    if (!next.has(step.failedPaymentId)) next.set(step.failedPaymentId, step);
  }
  return others.map((other) => {
    const step = next.get(other.failedPaymentId);
    const near = step && step.customBody === null && step.dueAt <= now.getTime() + COVER_WINDOW_MS;
    return { ...other, coversStepId: near ? step.id : null };
  });
}

/** `payUrl` is set when the email's own link does not settle this payment. */
export interface AlsoDueLine extends AlsoDuePayment {
  payUrl: string | null;
}

/**
 * Lists the other payments under the body's link, whoever wrote the body. The amounts are ours, so no model or stored
 * copy can get them wrong. A total only when all are in one currency.
 */
export function withAlsoDue(
  bodyHtml: string,
  baseUrl: string,
  payment: { amountCents: number; currency: string },
  others: readonly AlsoDueLine[],
): string {
  if (others.length === 0) return bodyHtml;
  const lines = others.map((other) => {
    const amount = formatMoney(other.amountCents, other.currency);
    const name = purchaseForEmail(other.purchase);
    const pay = other.payUrl ? ` (<a href="${other.payUrl}">settle this payment</a>)` : "";
    return `<li>${name ? `${escapeHtml(name)}: ${amount}` : `A payment of ${amount}`}${pay}</li>`;
  });
  const oneCurrency = others.every((o) => o.currency === payment.currency);
  const total = others.reduce((sum, o) => sum + o.amountCents, payment.amountCents);
  const block = [
    `<p>${others.length === 1 ? "This payment" : "These payments"} also did not go through:</p>`,
    `<ul>${lines.join("")}</ul>`,
    oneCurrency
      ? `<p>With the payment above, ${formatMoney(total, payment.currency)} is due in total.</p>`
      : "",
  ].join("");

  const link = bodyHtml.indexOf(`${baseUrl}${ENGAGEMENT_CLICK_PATH}/`);
  const close = link === -1 ? -1 : bodyHtml.indexOf("</p>", link);
  if (close === -1) return `${bodyHtml}${block}`;
  const at = close + "</p>".length;
  return `${bodyHtml.slice(0, at)}${block}${bodyHtml.slice(at)}`;
}

/**
 * Commit in one batch with, and before, the email's own step: covering updates land only while that step is unrecorded,
 * so a second run covers nothing more.
 */
export function buildCarriedRecords(
  db: Db,
  email: { stepId: string; accountId: string },
  others: readonly AlsoDuePayment[],
  now: Date,
) {
  const lead = alias(recoverySteps, "lead_step");
  const unrecorded = exists(
    db
      .select({ one: sql`1` })
      .from(lead)
      .where(and(eq(lead.id, email.stepId), isNull(lead.executedAt))),
  );
  const outcome = { executedAt: now, result: EMAIL_COVERED, sentWithStepId: email.stepId } as const;
  return others.map((other) =>
    other.coversStepId
      ? db
          .update(recoverySteps)
          .set({ ...outcome, nextRetryAt: null, lastAttemptError: null })
          .where(
            and(
              eq(recoverySteps.id, other.coversStepId),
              isNull(recoverySteps.executedAt),
              unrecorded,
            ),
          )
      : db
          .insert(recoverySteps)
          .values({
            // One per email and payment, however often the step is recorded.
            id: `listed:${email.stepId}:${other.failedPaymentId}`,
            accountId: email.accountId,
            failedPaymentId: other.failedPaymentId,
            stepType: EMAIL_LISTED,
            scheduledAt: now,
            ...outcome,
          })
          .onConflictDoNothing(),
  );
}
