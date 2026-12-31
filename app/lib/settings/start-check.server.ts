import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { chunked, inList } from "@dustinedwards/site-runtime/d1";

import { accounts, type Db, failedPayments, recoverySteps, stripeConnections } from "~/db";
import {
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_STRIPE_RETRYING,
  FAILED_PAYMENT_STATUS_WAITING,
} from "~/lib/constants";
import {
  AFTER_SAVED_CARD_MS,
  queryRunnableStep,
  stepPendingCondition,
  toEmailContext,
  neverStartedCondition,
} from "~/lib/cron/due-steps";
import { readVerdict, type Verdict } from "~/lib/cron/email-guard";
import { templateInputFor } from "~/lib/engine/execute-step";
import { type CurrencyAmount, formatAmounts, groupSumByCurrency } from "~/lib/money/totals";
import type { TemplateEmailInput } from "~/lib/recovery/email-template";
import { isOneTimePayment } from "~/lib/recovery/payment-kind";
import { isEmailStep, isRetryStep, planRecoverySteps, unpaidSince } from "~/lib/recovery/schedule";
import {
  type ConnectionCredential,
  canReachConnection,
  reachConnection,
} from "~/lib/stripe/connection-client";
import { connectionCredentialColumns } from "~/lib/stripe/connections.server";

import { keepsStep, tooOldCondition } from "./start-recovery.server";

// WHAT TURNING RECOVERY ON WILL START, counted before the merchant presses the button. Which payments are too old and
// which steps they keep are start-recovery.server.ts's own rules, and whether a payment is still owed is the read made
// before every email (cron/email-guard.ts), so the count and what then runs cannot disagree. A customer can still pay
// between the two, so the page says when it was counted.

/** The newest payments read in Stripe for one count; the rest are reported as not checked. */
const CHECK_LIMIT = 200;
const CHECKS_AT_ONCE = 10;

/** Why a payment is not started, in the order the page lists them. */
const LEFT_REASONS = {
  paid: "Already paid or void",
  ended: "The subscription has ended",
  retrying: "Stripe is still retrying. Foxhound starts if Stripe gives up.",
  queued: "Waiting behind the same customer's other payment",
  too_old: "Failed too long ago",
  closed: "The checkout has closed",
  one_time_off: "One-time payment emails are off",
};
type LeftReason = keyof typeof LEFT_REASONS;

interface PaymentGroup {
  count: number;
  totals: CurrencyAmount[];
}

export interface StartCheck {
  checkedAt: Date;
  starting: PaymentGroup & { emailOnly: number };
  /** The line about those not read in Stripe for this count, which turning recovery on starts too. */
  unchecked: string | null;
  /** When the first retry and the first email go out if recovery is turned on now; null when there is none. */
  firstRetryAt: Date | null;
  firstEmailAt: Date | null;
  left: (PaymentGroup & { reason: string })[];
  /** First emails of payments that will start, with no customer named: one, and one for an older failure. */
  emails: TemplateEmailInput[];
}

function readHeldPayments(db: Db, accountId: string, now: Date) {
  return db
    .select({
      id: failedPayments.id,
      status: failedPayments.status,
      kind: failedPayments.kind,
      invoiceId: failedPayments.stripeInvoiceId,
      amountCents: failedPayments.amountCents,
      currency: failedPayments.currency,
      customerEmail: failedPayments.customerEmail,
      stripeCustomerId: failedPayments.stripeCustomerId,
      detectedAt: failedPayments.detectedAt,
      oneTimeEmailsEnabled: accounts.oneTimeEmailsEnabled,
      // Stripe still has one it is retrying, and its age is not counted until Stripe gives up.
      tooOld:
        sql`${failedPayments.status} <> ${FAILED_PAYMENT_STATUS_STRIPE_RETRYING} and ${tooOldCondition(now)}`.mapWith(
          Boolean,
        ),
      connection: connectionCredentialColumns,
    })
    .from(failedPayments)
    .innerJoin(accounts, eq(accounts.id, failedPayments.accountId))
    .innerJoin(stripeConnections, eq(stripeConnections.id, failedPayments.stripeConnectionId))
    .where(
      and(
        eq(failedPayments.accountId, accountId),
        isNull(failedPayments.deletedAt),
        isNull(stripeConnections.disconnectedAt),
        inArray(failedPayments.status, [
          FAILED_PAYMENT_STATUS_ACTIVE,
          FAILED_PAYMENT_STATUS_WAITING,
          FAILED_PAYMENT_STATUS_STRIPE_RETRYING,
        ]),
        neverStartedCondition(),
      ),
    )
    .orderBy(desc(failedPayments.detectedAt), asc(failedPayments.id));
}
type HeldPayment = Awaited<ReturnType<typeof readHeldPayments>>[number];

interface PlannedStep {
  id: string;
  stepType: string;
  at: Date;
}

/** Each payment's pending steps that a start keeps, with when each would run if it began at `now`. */
async function stepsIfStarted(db: Db, payments: HeldPayment[], now: Date) {
  const failedAt = new Map(payments.map((p) => [p.id, p.detectedAt]));
  const pending = await db
    .select({
      id: recoverySteps.id,
      failedPaymentId: recoverySteps.failedPaymentId,
      stepType: recoverySteps.stepType,
      paymentMethodId: recoverySteps.paymentMethodId,
      scheduledAt: recoverySteps.scheduledAt,
    })
    .from(recoverySteps)
    .where(and(inList(recoverySteps.failedPaymentId, [...failedAt.keys()]), stepPendingCondition()))
    .orderBy(asc(recoverySteps.scheduledAt));
  const withCard = new Set(pending.filter((s) => s.paymentMethodId).map((s) => s.failedPaymentId));
  const plans = new Map<string, PlannedStep[]>();
  const firstAt = new Map<string, number>();
  for (const step of pending) {
    // A card saved while the payment waited is charged at once, apart from the plan.
    if (step.paymentMethodId) {
      const plan = plans.get(step.failedPaymentId) ?? [];
      plan.unshift({ id: step.id, stepType: step.stepType, at: now });
      plans.set(step.failedPaymentId, plan);
      continue;
    }
    const first = firstAt.get(step.failedPaymentId) ?? step.scheduledAt.getTime();
    firstAt.set(step.failedPaymentId, first);
    const offset = step.scheduledAt.getTime() - first;
    if (!keepsStep(failedAt.get(step.failedPaymentId)!, offset, now)) continue;
    const plan = plans.get(step.failedPaymentId) ?? [];
    // A sequence already late starts now, or after a saved card's charge; one still to come keeps its time.
    const start = now.getTime() + (withCard.has(step.failedPaymentId) ? AFTER_SAVED_CARD_MS : 0);
    plan.push({
      id: step.id,
      stepType: step.stepType,
      at: new Date(Math.max(first, start) + offset),
    });
    plans.set(step.failedPaymentId, plan);
  }
  return plans;
}

/** Every payment's answer from Stripe, by id; a payment past the limit or that could not be read has none. */
async function readVerdicts(env: Env, payments: HeldPayment[], now: Date) {
  const verdicts = new Map<string, Verdict>();
  const clients = new Map<string, ReturnType<typeof reachConnection>>();
  const clientFor = (connection: ConnectionCredential) => {
    const client = clients.get(connection.stripeUserId) ?? reachConnection(env, connection);
    clients.set(connection.stripeUserId, client);
    return client;
  };
  for (const batch of chunked(payments.slice(0, CHECK_LIMIT), CHECKS_AT_ONCE)) {
    await Promise.all(
      batch.map(async (payment) => {
        if (!canReachConnection(payment.connection)) return;
        try {
          const stripe = await clientFor(payment.connection);
          verdicts.set(payment.id, await readVerdict(stripe, payment, now));
        } catch {
          // Counted as not checked. The error is not logged: it can carry the customer's address.
        }
      }),
    );
  }
  return verdicts;
}

/** The waiting one-time payments whose turn comes at once, because none ahead of them starts: each customer's oldest
 *  (cron/one-time-waiting.ts), with the plan it then gets. */
function nextInLine(accountId: string, fresh: HeldPayment[], now: Date) {
  const customer = (p: HeldPayment) => p.customerEmail.trim().toLowerCase();
  const busy = new Set(
    fresh
      .filter((p) => p.status === FAILED_PAYMENT_STATUS_ACTIVE && isOneTimePayment(p.kind))
      .map(customer),
  );
  const next = new Map<string, PlannedStep[]>();
  for (const payment of [...fresh].reverse()) {
    if (payment.status !== FAILED_PAYMENT_STATUS_WAITING || busy.has(customer(payment))) continue;
    busy.add(customer(payment));
    const plan = planRecoverySteps({
      failedPaymentId: payment.id,
      accountId,
      declineCategory: "unknown",
      detectedAt: now,
      kind: payment.kind,
    });
    // Not written yet, so there is no email of it to show.
    next.set(
      payment.id,
      plan.map((s) => ({ id: "", stepType: s.stepType, at: s.scheduledAt })),
    );
  }
  return next;
}

/** Why a payment is not started, "unchecked" when it starts unread, or null when it starts and is owed. */
function leftReason(
  payment: HeldPayment,
  verdict: Verdict | undefined,
  next: ReadonlySet<string>,
): LeftReason | "unchecked" | null {
  if (verdict?.is === "paid" || verdict?.is === "canceled") return "paid";
  if (verdict?.is === "ended") return "ended";
  if (verdict?.is === "closed") return "closed";
  if (payment.status === FAILED_PAYMENT_STATUS_STRIPE_RETRYING) return "retrying";
  if (isOneTimePayment(payment.kind) && !payment.oneTimeEmailsEnabled) return "one_time_off";
  if (payment.status === FAILED_PAYMENT_STATUS_WAITING && !next.has(payment.id)) return "queued";
  return verdict?.is === "owed" ? null : "unchecked";
}

const group = (payments: HeldPayment[]): PaymentGroup => ({
  count: payments.length,
  totals: groupSumByCurrency(payments.map((p) => ({ currency: p.currency, cents: p.amountCents }))),
});

function uncheckedLine(payments: HeldPayment[]): string | null {
  const { count, totals } = group(payments);
  if (count === 0) return null;
  const [noun, start] =
    count === 1 ? ["payment", "It starts too, and is"] : ["payments", "These start too; each is"];
  return `${count} ${noun}, ${formatAmounts(totals)}: not checked in Stripe yet. ${start} checked before its first email.`;
}

const earliest = (dates: Date[]): Date | null =>
  dates.length === 0 ? null : new Date(Math.min(...dates.map((d) => d.getTime())));

/** The first email a payment will get, as its template builds it, with no customer named. */
async function firstEmail(
  db: Db,
  accountId: string,
  stepId: string,
): Promise<TemplateEmailInput | null> {
  const row = await queryRunnableStep(db, accountId, stepId);
  return row ? { ...templateInputFor(toEmailContext(row), "#"), customerName: null } : null;
}

export async function readStartCheck(
  env: Env,
  db: Db,
  accountId: string,
  now: Date,
): Promise<StartCheck> {
  const held = await readHeldPayments(db, accountId, now);
  const fresh = held.filter((p) => !p.tooOld);
  const [verdicts, plans] = await Promise.all([
    readVerdicts(env, fresh, now),
    stepsIfStarted(db, fresh, now),
  ]);
  const next = nextInLine(accountId, fresh, now);
  for (const [id, plan] of next) plans.set(id, plan);

  const starting: HeldPayment[] = [];
  const unchecked: HeldPayment[] = [];
  const left = new Map<LeftReason, HeldPayment[]>([["too_old", held.filter((p) => p.tooOld)]]);
  for (const payment of fresh) {
    const reason = leftReason(payment, verdicts.get(payment.id), new Set(next.keys()));
    if (reason === null) starting.push(payment);
    else if (reason === "unchecked") unchecked.push(payment);
    else {
      const same = left.get(reason);
      if (same) same.push(payment);
      else left.set(reason, [payment]);
    }
  }

  const firstOf = (payment: HeldPayment, matches: (stepType: string) => boolean) =>
    plans.get(payment.id)?.find((s) => matches(s.stepType));
  const firstEmails = starting.flatMap((payment) => {
    const step = firstOf(payment, isEmailStep);
    if (!step || payment.customerEmail.trim() === "") return [];
    const late =
      !isOneTimePayment(payment.kind) && unpaidSince(step.stepType, payment.detectedAt, now);
    return [{ ...step, late: Boolean(late) }];
  });
  const firstRetries = starting.flatMap((p) => firstOf(p, isRetryStep) ?? []);
  const written = firstEmails.filter((s) => s.id !== "");
  const shown = [written.find((s) => !s.late), written.find((s) => s.late)];
  const emails = await Promise.all(
    shown.flatMap((s) => (s ? [firstEmail(db, accountId, s.id)] : [])),
  );

  return {
    checkedAt: now,
    starting: { ...group(starting), emailOnly: starting.length - firstRetries.length },
    unchecked: uncheckedLine(unchecked),
    firstRetryAt: earliest(firstRetries.map((s) => s.at)),
    firstEmailAt: earliest(firstEmails.map((s) => s.at)),
    left: (Object.keys(LEFT_REASONS) as LeftReason[]).flatMap((reason) => {
      const payments = left.get(reason) ?? [];
      return payments.length === 0 ? [] : [{ reason: LEFT_REASONS[reason], ...group(payments) }];
    }),
    emails: emails.filter((e) => e !== null),
  };
}
