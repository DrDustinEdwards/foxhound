import { and, eq } from "drizzle-orm";

import { failedPayments, recoveredPayments, type Db } from "~/db";
import { byAccountActive } from "~/db/scope";
import {
  type DeclineCategory,
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_CANCELLED,
  FAILED_PAYMENT_STATUS_STRIPE_RETRYING,
  FAILED_PAYMENT_STATUS_UNRECOVERED,
  MINUTE_MS,
} from "~/lib/constants";
import { heldReason } from "~/lib/recovery/held-reason.server";
import { DECLINE_CATEGORY_LABELS } from "~/lib/recovery/labels";
import { isEmailStep, isRetryStep } from "~/lib/recovery/schedule";
import { listStepsForFailedPayments } from "~/lib/recovery/step-queries.server";
import { STEP_CANCELLED, stepTookEffect } from "~/lib/recovery/step-state";
import { readRecoverySwitch } from "~/lib/settings/queries.server";

import { linePath, type Stop } from "./progress-line";

/** Where one failed payment's recovery stands, from the steps it really has. */
export interface PaymentProgress {
  /** What failed: "Soft decline: insufficient funds". */
  caption: string;
  /** Its picture and the same in words, or null when no step is planned. */
  line: { image: string; words: string } | null;
  /** How it ended, or why nothing is being sent. */
  note: string | null;
  next: { what: string; at: Date } | null;
}

/** Minutes, then hours for the first day, then days, as the home page's schedule counts them. */
function since(start: Date, at: Date): { label: string; words: string } {
  const minutes = Math.max(1, Math.round((at.getTime() - start.getTime()) / MINUTE_MS));
  const hours = Math.round(minutes / 60);
  const counted = (count: number, unit: string) => ({
    label: `${count}${unit[0]}`,
    words: `${count} ${unit}${count === 1 ? "" : "s"}`,
  });
  if (minutes < 60) return counted(minutes, "minute");
  if (hours < 24) return counted(hours, "hour");
  const days = Math.round(hours / 24);
  return { label: `${days}d`, words: `day ${days}` };
}

const ENDED: Record<string, string> = {
  [FAILED_PAYMENT_STATUS_UNRECOVERED]: "Recovery ended without a payment",
  [FAILED_PAYMENT_STATUS_CANCELLED]: "No more emails or card retries",
  [FAILED_PAYMENT_STATUS_STRIPE_RETRYING]: "Stripe is still retrying this payment",
};

export async function paymentProgress(
  db: Db,
  accountId: string,
  origin: string,
  id: string,
): Promise<PaymentProgress | null> {
  const [[payment], [paid], rows, { neverOn }] = await Promise.all([
    db
      .select()
      .from(failedPayments)
      .where(
        and(
          byAccountActive(failedPayments.accountId, failedPayments.deletedAt, accountId),
          eq(failedPayments.id, id),
        ),
      )
      .limit(1),
    db
      .select({ at: recoveredPayments.recoveredAt })
      .from(recoveredPayments)
      .where(
        and(
          byAccountActive(recoveredPayments.accountId, recoveredPayments.deletedAt, accountId),
          eq(recoveredPayments.failedPaymentId, id),
        ),
      )
      .orderBy(recoveredPayments.recoveredAt)
      .limit(1),
    listStepsForFailedPayments(db, accountId, [id]),
    readRecoverySwitch(db, accountId),
  ]);
  if (!payment) return null;

  const active = payment.status === FAILED_PAYMENT_STATUS_ACTIVE;
  const kind = payment.declineCategory as DeclineCategory;
  const caption = [
    DECLINE_CATEGORY_LABELS[kind] ?? DECLINE_CATEGORY_LABELS.unknown,
    payment.declineCode?.replaceAll("_", " "),
  ]
    .filter(Boolean)
    .join(": ");
  const held = heldReason(payment, rows, neverOn);
  if (held) return { caption, line: null, note: held, next: null };

  const steps = rows
    .filter(({ stepType }) => isRetryStep(stepType) || isEmailStep(stepType))
    // A canceled step of an open payment was replaced by another.
    .filter(({ result }) => !(active && result === STEP_CANCELLED))
    .map((step) => {
      const retry = isRetryStep(step.stepType);
      const at = step.executedAt ?? step.scheduledAt;
      const { label, words } = since(payment.detectedAt, at);
      return {
        at,
        paid: step.result === "retry_succeeded",
        waiting: step.executedAt === null,
        words: `${retry ? "card retry" : "email"} ${label.endsWith("d") ? "on " : "at "}${words}`,
        what: retry ? "card retry" : "email",
        stop: {
          mark: retry ? "retry" : "email",
          reached: stepTookEffect(step),
          label,
        } as Stop,
      };
    })
    .sort((a, b) => a.at.getTime() - b.at.getTime());

  const stops = steps.map(({ stop, paid: won }): Stop => (won ? { ...stop, mark: "won" } : stop));
  const byRetry = steps.find((step) => step.paid);
  const paidAt = paid && since(payment.detectedAt, paid.at);
  if (paidAt && !byRetry) {
    const after = steps.findIndex((step) => step.waiting || step.at > paid.at);
    const won: Stop = { mark: "won", reached: true, label: paidAt.label };
    stops.splice(after === -1 ? stops.length : after, 0, won);
  }
  stops.unshift({ mark: "point", reached: true, label: "Failed" });
  let note = ENDED[payment.status] ?? null;
  if (paidAt)
    note = byRetry
      ? `Paid by the ${byRetry.words}`
      : `Paid ${paidAt.label.endsWith("d") ? `on ${paidAt.words}` : `after ${paidAt.words}`}`;

  const list = (some: typeof steps) => some.map((step) => step.words).join(", ");
  const done = list(steps.filter((step) => step.stop.reached));
  const waiting = active ? steps.filter((step) => step.waiting) : [];
  const words = [
    done && `Done: ${done}.`,
    waiting.length > 0 && `To come: ${list(waiting)}.`,
    paidAt && `${note}.`,
  ]
    .filter(Boolean)
    .join(" ");
  return {
    caption,
    line:
      steps.length > 0
        ? { image: `${origin}${linePath(kind, stops)}`, words: words || caption }
        : null,
    note,
    next: waiting[0] ? { what: waiting[0].what, at: waiting[0].at } : null,
  };
}
