import { and, desc, eq, isNull } from "drizzle-orm";

import type { Db } from "~/db";
import { accounts, earlyFraudWarnings, getDb, stripeConnections } from "~/db";
import { executeMoneyWrite } from "~/lib/money/execute";
import { reachConnection, stripeForConnection } from "~/lib/stripe/connection-client";
import { asId } from "~/lib/stripe/ids";

import { isDefiniteRefusal } from "./accept.server";
import {
  EARLY_FRAUD_WARNING_TEMPLATE,
  EARLY_FRAUD_WARNINGS_PATH,
  earlyFraudWarningNotice,
  isOpenWarning,
  REFUND_MESSAGES,
  type RefundRefusal,
  warningCustomerLabel,
} from "./fraud-warnings";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import { disputeNoticeFooterNote } from "./notices";
import { appUrl, type DisputeNoticeOutcome, send } from "./notices.server";
import { getConnectionCredential } from "./queries.server";

import { errorMessage } from "@dustinedwards/site-runtime/log";
// Early fraud warning reads and writes (words: ./fraud-warnings.ts). The refund is the merchant's choice, guarded like
// the dispute Accept: read under the signed-in account, Stripe asked first, then written. A charge already refunded
// or disputed at Stripe is never refunded here.

export type WarningRow = typeof earlyFraudWarnings.$inferSelect;

/** `any`: the section shows only if the account has ever had a warning. */
export async function listEarlyFraudWarnings(
  db: Db,
  accountId: string,
): Promise<{ open: WarningRow[]; any: boolean }> {
  const rows = await db
    .select()
    .from(earlyFraudWarnings)
    .where(eq(earlyFraudWarnings.accountId, accountId))
    .orderBy(desc(earlyFraudWarnings.createdAt));
  return { open: rows.filter(isOpenWarning), any: rows.length > 0 };
}

async function findEarlyFraudWarning(
  db: Db,
  accountId: string,
  warningId: string,
): Promise<WarningRow | null> {
  const [row] = await db
    .select()
    .from(earlyFraudWarnings)
    .where(and(eq(earlyFraudWarnings.id, warningId), eq(earlyFraudWarnings.accountId, accountId)))
    .limit(1);
  return row ?? null;
}

export interface WarningCharge {
  amountCents: number;
  currency: string;
  customerId: string | null;
  customerEmail: string | null;
  customerName: string | null;
  paymentIntentId: string | null;
}

/**
 * The warned charge, read from the connected account when the warning arrives.
 * THROWS on any failure, so the webhook 500s and Stripe redelivers with nothing claimed: a row without the amount
 * would be a guess.
 */
export async function readWarningCharge(
  env: Env,
  connectionId: string,
  chargeId: string,
): Promise<WarningCharge> {
  const connection = await getConnectionCredential(getDb(env), connectionId);
  if (!connection) throw new Error("connection cannot be reached");
  const charge = await (await reachConnection(env, connection)).charges.retrieve(chargeId);
  return {
    amountCents: charge.amount,
    currency: charge.currency,
    customerId: asId(charge.customer),
    customerEmail: charge.billing_details?.email ?? charge.receipt_email ?? null,
    customerName: charge.billing_details?.name ?? null,
    paymentIntentId: asId(charge.payment_intent),
  };
}

/**
 * Gated like sendDisputeCreatedNotice: notification address only, nothing while paused, once per warning. Never throws.
 */
export async function sendEarlyFraudWarningNotice(
  env: Env,
  ctx: { accountId: string; warningId: string },
): Promise<DisputeNoticeOutcome> {
  try {
    const [row] = await getDb(env)
      .select({
        warning: earlyFraudWarnings,
        notificationEmail: accounts.notificationEmail,
        processingPaused: accounts.processingPaused,
        senderName: stripeConnections.senderName,
      })
      .from(earlyFraudWarnings)
      .innerJoin(accounts, eq(accounts.id, earlyFraudWarnings.accountId))
      .leftJoin(stripeConnections, eq(stripeConnections.id, earlyFraudWarnings.stripeConnectionId))
      .where(
        and(
          eq(earlyFraudWarnings.id, ctx.warningId),
          eq(earlyFraudWarnings.accountId, ctx.accountId),
        ),
      )
      .limit(1);
    if (!row || !isOpenWarning(row.warning)) return { kind: "skipped", reason: "not_found" };
    if (row.processingPaused) return { kind: "skipped", reason: "paused" };
    if (!row.notificationEmail) return { kind: "skipped", reason: "no_recipient" };
    const w = row.warning;
    const notice = {
      ...earlyFraudWarningNotice({
        amountCents: w.amountCents,
        currency: w.currency,
        customerLabel: warningCustomerLabel(w),
        fraudType: w.fraudType,
        chargeId: w.stripeChargeId,
        pageUrl: appUrl(env, EARLY_FRAUD_WARNINGS_PATH),
      }),
      footerNote: disputeNoticeFooterNote(row.senderName, new Date().getUTCFullYear()),
    };
    return await send(
      env,
      ctx.accountId,
      row.notificationEmail,
      notice,
      EARLY_FRAUD_WARNING_TEMPLATE,
      `early-fraud-warning:${w.id}`,
      null,
    );
  } catch (err) {
    const message = errorMessage(err);
    console.error(
      `early fraud warning notice failed for account ${ctx.accountId} warning ${ctx.warningId}:`,
      message,
    );
    return { kind: "error", message };
  }
}

export type RefundWarningResult =
  /** `processing`: Stripe accepted the refund and has not finished it, so nothing is recorded yet. `amount` is what
   *  Stripe refunds, less than the charge when part of it was refunded before. */
  | { status: "refunded" | "processing"; refundId: string; amount: string }
  | { status: "error"; reason: RefundRefusal; message: string };

function refused(reason: RefundRefusal, detail?: string): RefundWarningResult {
  return { status: "error", reason, message: detail ?? REFUND_MESSAGES[reason] };
}

/**
 * Refund the charge behind one warning. Never throws for an expected refusal; a database failure after Stripe refunded says so.
 */
export async function refundEarlyFraudWarning(
  env: Env,
  input: { accountId: string; warningId: string; now: Date },
): Promise<RefundWarningResult> {
  const db = getDb(env);
  const warning = await findEarlyFraudWarning(db, input.accountId, input.warningId);
  if (!warning) return refused("not_found");
  if (warning.refundedAt) return refused("already_refunded");
  if (warning.dismissedAt) return refused("dismissed");
  if (!warning.actionable) return refused("not_actionable");

  const stripe = warning.stripeConnectionId
    ? await stripeForConnection(env, await getConnectionCredential(db, warning.stripeConnectionId))
    : null;
  if (!stripe) return refused("no_connection");

  // Read Stripe's charge now: the warning row can be behind it.
  let refundId: string;
  let amount: string;
  try {
    const charge = await stripe.charges.retrieve(warning.stripeChargeId);
    if (charge.refunded) return refused("stripe_refunded");
    if (charge.disputed) return refused("stripe_disputed");
    const refund = await stripe.refunds.create(
      { charge: warning.stripeChargeId, reason: "fraudulent" },
      { idempotencyKey: `early-fraud-warning-refund:${warning.stripeWarningId}` },
    );
    refundId = refund.id;
    amount = formatMoney(refund.amount, refund.currency);
    // A refund is not always done when Stripe answers: https://docs.stripe.com/api/refunds/object (status).
    if (refund.status === "failed" || refund.status === "canceled") return refused("stripe_failed");
    if (refund.status !== "succeeded") return { status: "processing", refundId, amount };
  } catch (error) {
    if (isDefiniteRefusal(error)) {
      return refused(
        "stripe_refused",
        `Stripe did not refund the charge: ${error instanceof Error ? error.message : "Stripe refused the request"}`,
      );
    }
    console.error("early fraud warning refund at Stripe has an unknown result", error);
    return refused("unknown");
  }

  try {
    await executeMoneyWrite(env, {
      accountId: input.accountId,
      idempotencyKey: `early-fraud-warning-refunded:${warning.id}`,
      build: (b) => [
        b
          .update(earlyFraudWarnings)
          .set({ refundedAt: input.now, stripeRefundId: refundId })
          .where(
            and(
              eq(earlyFraudWarnings.id, warning.id),
              eq(earlyFraudWarnings.accountId, input.accountId),
              isNull(earlyFraudWarnings.refundedAt),
            ),
          ),
      ],
    });
  } catch (err) {
    console.error("early fraud warning refund write failed after Stripe refunded", err);
    return refused("not_recorded");
  }
  return { status: "refunded", refundId, amount };
}

/**
 * Returns whether a row was open to dismiss.
 */
async function dismissEarlyFraudWarning(
  env: Env,
  input: { accountId: string; warningId: string; now: Date },
): Promise<boolean> {
  const warning = await findEarlyFraudWarning(getDb(env), input.accountId, input.warningId);
  if (!warning || !isOpenWarning(warning)) return false;
  await executeMoneyWrite(env, {
    accountId: input.accountId,
    idempotencyKey: `early-fraud-warning-dismissed:${warning.id}`,
    build: (b) => [
      b
        .update(earlyFraudWarnings)
        .set({ dismissedAt: input.now })
        .where(
          and(
            eq(earlyFraudWarnings.id, warning.id),
            eq(earlyFraudWarnings.accountId, input.accountId),
            isNull(earlyFraudWarnings.dismissedAt),
            isNull(earlyFraudWarnings.refundedAt),
          ),
        ),
    ],
  });
  return true;
}

const WARNING_INTENTS = ["refund_warning_confirm", "refund_warning", "dismiss_warning"] as const;
type WarningIntent = (typeof WARNING_INTENTS)[number];

export function isWarningIntent(intent: string): intent is WarningIntent {
  return (WARNING_INTENTS as readonly string[]).includes(intent);
}

type WarningActionData = { efwConfirm: string } | { efw: { ok: boolean; message: string } };

/**
 * Runs under the account the app shell resolved, so another account's id is "not found". The demo never reaches here:
 * the shell refuses every non-GET.
 */
export async function runWarningAction(
  env: Env,
  accountId: string,
  intent: WarningIntent,
  warningId: string,
): Promise<{ data: WarningActionData; status: number }> {
  if (intent === "refund_warning_confirm") {
    const warning = await findEarlyFraudWarning(getDb(env), accountId, warningId);
    if (!warning)
      return { data: { efw: { ok: false, message: REFUND_MESSAGES.not_found } }, status: 404 };
    return { data: { efwConfirm: warning.id }, status: 200 };
  }
  if (intent === "dismiss_warning") {
    const dismissed = await dismissEarlyFraudWarning(env, {
      accountId,
      warningId,
      now: new Date(),
    });
    return dismissed
      ? {
          data: { efw: { ok: true, message: "Warning dismissed. The charge was not refunded." } },
          status: 200,
        }
      : { data: { efw: { ok: false, message: "That warning is no longer open." } }, status: 409 };
  }
  const result = await refundEarlyFraudWarning(env, { accountId, warningId, now: new Date() });
  if (result.status !== "error") {
    const message =
      result.status === "refunded"
        ? `Refunded ${result.amount}. Stripe refund ${result.refundId}.`
        : `Stripe accepted the ${result.amount} refund and is still processing it. Check refund ${result.refundId} in Stripe; this warning clears when Stripe reports the change.`;
    return { data: { efw: { ok: true, message } }, status: 200 };
  }
  return {
    data: { efw: { ok: false, message: result.message } },
    status: result.reason === "not_found" ? 404 : result.reason === "unknown" ? 502 : 409,
  };
}
