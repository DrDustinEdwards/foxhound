import { and, eq } from "drizzle-orm";

import { accounts, getDb } from "~/db";

import { accountBillingEligibleCondition } from "~/db/billable";
import { settleEmailedInvoice, writeAttempt } from "./charge-attempt";
import { PLATFORM_CHARGES_ENABLED } from "./charges-switch";
import { dropReversedFeeLines } from "./credit-note";
import { decideFeeRetryAction, billingStatusForSettledStripeStatus } from "./fee-retry";
import {
  ensurePlatformCustomer,
  lookupPlatformBillingEmail,
  storePlatformCustomer,
} from "./platform-customer";
import { loadLines, queryStrandedInvoices, type StrandedInvoice } from "./stranded-invoices";
import {
  chargeableLines,
  createPlatformInvoice,
  finalizePlatformInvoice,
  findPlatformInvoiceByBillingId,
  payPlatformInvoice,
} from "./stripe-invoice";
import { errorMessage } from "@dustinedwards/site-runtime/log";

// The charge retry sweep: it makes a committed billing_invoices row whose charge never landed
// recoverable. It runs at the start of runMonthlyBilling, so an outstanding fee is settled before
// another is raised on top of it. A row is stranded in one of two modes:
//   1. createPlatformInvoice threw: our ledger row committed, Stripe has nothing, and the invoice's
//      idempotency key stops the next run re-billing the period.
//   2. createPlatformInvoice succeeded and the follow-up ref write failed: Stripe charged, and our row
//      still says draft with no stripe_invoice_id.

type SweepOutcome = "charged" | "adopted" | "retried" | "gave_up" | "skipped" | "failed";

export interface SweepResult {
  invoiceId: string;
  outcome: SweepOutcome;
  reason: string;
}

/** Whether an account may still be charged, as of right now. */
interface ChargeGuard {
  billingEligible: boolean;
}

/** Re-read the billing gate for one account, fresh, so a brake engaged mid-sweep stops the next charge. */
async function checkChargeGuard(env: Env, accountId: string): Promise<ChargeGuard> {
  const db = getDb(env);
  const rows = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.id, accountId), accountBillingEligibleCondition()))
    .limit(1);
  return { billingEligible: rows.length > 0 };
}

/**
 * A guard READ that failed, as distinct from a charge that failed.
 *
 * The sweep catches per-invoice errors and continues to the next invoice, which
 * is right for a charge: one merchant's Stripe failure must not stop the
 * others. "I cannot tell whether the brake is engaged" is not a per-invoice
 * problem, and continuing past it on a sweep that collects from saved cards is
 * fail-open.
 */
export class ChargeGuardReadError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "billing guard read failed");
    this.name = "ChargeGuardReadError";
    this.cause = cause;
  }
}

/** Injectable Stripe seams, so the sweep is testable without a network call. */
export interface ChargeRetryDeps {
  findExisting: typeof findPlatformInvoiceByBillingId;
  create: typeof createPlatformInvoice;
  finalize: typeof finalizePlatformInvoice;
  pay: typeof payPlatformInvoice;
  /** Re-read the billing gate. Default: the real per-account read. */
  checkGuard: (env: Env, accountId: string) => Promise<ChargeGuard>;
  /** Make a platform customer for an account with none. Default: the real one. */
  ensureCustomer: (env: Env, accountId: string) => Promise<string>;
}

/** Create an account's platform customer at Stripe. Does not persist: the caller stores it. */
async function makePlatformCustomer(env: Env, accountId: string): Promise<string> {
  const [row] = await getDb(env)
    .select({ name: accounts.name })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  return ensurePlatformCustomer(env, {
    existingCustomerId: null,
    accountId,
    accountName: row?.name ?? null,
  });
}

/**
 * Settle one stranded invoice.
 *
 * Only when Stripe genuinely has no invoice for this billing_invoices id do we
 * make one. After that the live Stripe status drives decideFeeRetryAction, so a
 * row that is locally stale because a webhook was lost is corrected rather than
 * re-charged.
 */
export async function retryInvoiceCharge(
  env: Env,
  invoice: StrandedInvoice,
  nowMs: number,
  deps: Partial<ChargeRetryDeps> = {},
): Promise<SweepResult> {
  const findExisting = deps.findExisting ?? findPlatformInvoiceByBillingId;
  const create = deps.create ?? createPlatformInvoice;
  const finalize = deps.finalize ?? finalizePlatformInvoice;
  const pay = deps.pay ?? payPlatformInvoice;
  const checkGuard = deps.checkGuard ?? checkChargeGuard;
  const now = new Date(nowMs);

  /**
   * Fresh gate read placed immediately before a money-moving Stripe call, so
   * the window between the sweep's loop-level check and the charge itself is
   * closed rather than merely narrow. Returns a skipped result the caller can
   * hand straight back: nothing is written, so the invoice survives untouched
   * to the next sweep.
   */
  const blockedByGuard = async (): Promise<SweepResult | null> => {
    let billingEligible: boolean;
    try {
      ({ billingEligible } = await checkGuard(env, invoice.accountId));
    } catch (err) {
      // Rethrown as a distinct type so the sweep's per-invoice catch can let it
      // through instead of swallowing it into `outcome: "failed"`.
      throw new ChargeGuardReadError(err);
    }
    if (billingEligible) return null;
    return {
      invoiceId: invoice.id,
      outcome: "skipped",
      reason: "account_not_billing_eligible",
    };
  };

  let platformCustomerId = invoice.platformCustomerId;
  if (!platformCustomerId) {
    const ensureCustomer = deps.ensureCustomer ?? makePlatformCustomer;
    try {
      const customerId = await ensureCustomer(env, invoice.accountId);
      await storePlatformCustomer(env, invoice.accountId, customerId);
      platformCustomerId = customerId;
    } catch (err) {
      console.error(
        `platform customer create failed for billing invoice ${invoice.id}:`,
        errorMessage(err),
      );
      return { invoiceId: invoice.id, outcome: "skipped", reason: "no_platform_customer" };
    }
  }

  const existing = await findExisting(env, invoice.id);

  if (!existing) {
    const attemptCount = invoice.chargeAttemptCount + 1;
    const decision = decideFeeRetryAction({
      // No live status to read: "draft" routes it through the caps, which bound a create that keeps failing.
      invoiceStatus: "draft",
      attemptCount: invoice.chargeAttemptCount,
      invoiceCreatedMs: invoice.createdAt.getTime(),
      nowMs,
    });
    if (decision.action === "give_up") {
      await writeAttempt(env, invoice, {
        status: "gave_up",
        stripeInvoiceId: null,
        hostedInvoiceUrl: null,
        attemptCount: invoice.chargeAttemptCount,
        now,
      });
      return { invoiceId: invoice.id, outcome: "gave_up", reason: decision.reason };
    }

    await dropReversedFeeLines(env, invoice);
    const { lines, periodStart } = await loadLines(env, invoice.id);
    if (lines.length === 0 || !periodStart) {
      return { invoiceId: invoice.id, outcome: "skipped", reason: "no_line_items" };
    }
    // Immediately before the charge, after the line-items read. `create` both
    // creates AND collects, so this is a money-moving call.
    const blockedBeforeCreate = await blockedByGuard();
    if (blockedBeforeCreate) return blockedBeforeCreate;
    let created;
    try {
      created = await create(env, {
        platformCustomerId,
        // Stripe bills a multi-currency customer in a second currency only when
        // `currency` is set on the invoice and on every invoice item; this is the
        // value that reaches both.
        currency: invoice.currency,
        lines,
        billingInvoiceId: invoice.id,
        periodStart,
        billingEmail: () => lookupPlatformBillingEmail(env, invoice.accountId),
      });
    } catch (err) {
      // Counted although the Stripe call failed, as the pay path does, so the attempt cap is reachable.
      await writeAttempt(env, invoice, {
        status: "payment_failed",
        stripeInvoiceId: null,
        hostedInvoiceUrl: null,
        attemptCount,
        now,
      });
      return {
        invoiceId: invoice.id,
        outcome: "failed",
        reason: err instanceof Error ? err.message : "charge create failed",
      };
    }
    await writeAttempt(env, invoice, {
      status: "finalized",
      stripeInvoiceId: created.stripeInvoiceId,
      hostedInvoiceUrl: created.hostedInvoiceUrl,
      attemptCount,
      now,
    });
    return { invoiceId: invoice.id, outcome: "charged", reason: "created" };
  }

  const liveStatus = existing.status ?? "open";

  // A draft is finalized only when its items add up to the chargeable lines we hold: createPlatformInvoice
  // attaches them one by one, and a throw midway leaves some. Re-attaching could double-bill (item keys
  // expire in 24 hours, the sweep runs monthly), so the draft is left for review.
  if (liveStatus === "draft") {
    const { lines } = await loadLines(env, invoice.id);
    if (
      (existing.total_excluding_tax ?? existing.total) !==
      chargeableLines(lines).reduce((sum, l) => sum + l.amountCents, 0)
    ) {
      return { invoiceId: invoice.id, outcome: "skipped", reason: "draft_lines_incomplete" };
    }
  }

  // An emailed invoice is never charged by the sweep; its writes keep the attempt count unchanged.
  if (existing.collection_method === "send_invoice") {
    return settleEmailedInvoice(env, invoice, existing, liveStatus, finalize, blockedByGuard, now);
  }
  const decision = decideFeeRetryAction({
    invoiceStatus: liveStatus,
    attemptCount: invoice.chargeAttemptCount,
    invoiceCreatedMs: invoice.createdAt.getTime(),
    nowMs,
  });

  if (decision.action === "sync_paid" || decision.action === "give_up") {
    // Either Stripe already settled this (mode 2: the charge landed, our
    // follow-up write did not) or it is terminal. Both are a local status
    // write, never another charge.
    const settled = billingStatusForSettledStripeStatus(liveStatus);
    await writeAttempt(env, invoice, {
      status: settled ?? "gave_up",
      stripeInvoiceId: existing.id ?? invoice.stripeInvoiceId,
      hostedInvoiceUrl: existing.hosted_invoice_url ?? null,
      attemptCount: invoice.chargeAttemptCount,
      now,
    });
    return {
      invoiceId: invoice.id,
      outcome: decision.action === "sync_paid" ? "adopted" : "gave_up",
      reason: decision.reason,
    };
  }

  const attemptCount = invoice.chargeAttemptCount + 1;
  const stripeInvoiceId = existing.id as string;

  // The second money-moving path: payPlatformInvoice collects on an existing Stripe invoice.
  const blockedBeforePay = await blockedByGuard();
  if (blockedBeforePay) return blockedBeforePay;

  try {
    // A Stripe DRAFT cannot be paid, it has to be finalized first (createPlatformInvoice threw on its own finalize).
    if (liveStatus === "draft") {
      await finalize(env, stripeInvoiceId, invoice.id);
    }
    const paid = await pay(env, stripeInvoiceId, attemptCount);
    await writeAttempt(env, invoice, {
      status: billingStatusForSettledStripeStatus(paid.status ?? "") ?? "payment_failed",
      stripeInvoiceId: paid.id ?? stripeInvoiceId,
      hostedInvoiceUrl: paid.hosted_invoice_url ?? existing.hosted_invoice_url ?? null,
      attemptCount,
      now,
    });
    return { invoiceId: invoice.id, outcome: "retried", reason: decision.reason };
  } catch (err) {
    // Counted although the Stripe call failed, so a permanently failing invoice reaches the attempt cap.
    await writeAttempt(env, invoice, {
      status: "payment_failed",
      stripeInvoiceId,
      hostedInvoiceUrl: existing.hosted_invoice_url ?? null,
      attemptCount,
      now,
    });
    return {
      invoiceId: invoice.id,
      outcome: "failed",
      reason: err instanceof Error ? err.message : "charge attempt failed",
    };
  }
}

/**
 * The whole sweep. Runs before the new period is billed. One invoice's failure
 * never aborts the rest, matching runMonthlyBilling's own per-account
 * isolation.
 */
export async function runChargeRetrySweep(
  env: Env,
  nowMs: number,
  opts: { limit?: number; deps?: Partial<ChargeRetryDeps> } = {},
): Promise<SweepResult[]> {
  if (!PLATFORM_CHARGES_ENABLED) return [];
  const stranded = await queryStrandedInvoices(env, opts.limit ?? 200);
  const checkGuard = opts.deps?.checkGuard ?? checkChargeGuard;
  const results: SweepResult[] = [];
  for (const invoice of stranded) {
    // Outside the per-invoice try/catch on purpose: if the brake cannot be read,
    // the safe answer on a sweep that charges saved cards is to stop the sweep.
    const guard = await checkGuard(env, invoice.accountId);
    if (!guard.billingEligible) {
      // Skipped, never failed: nothing went wrong and nothing was written, so
      // the invoice is untouched and the next sweep picks it up.
      results.push({
        invoiceId: invoice.id,
        outcome: "skipped",
        reason: "account_not_billing_eligible",
      });
      continue;
    }
    try {
      results.push(await retryInvoiceCharge(env, invoice, nowMs, opts.deps));
    } catch (err) {
      // A guard read that failed is not this invoice's problem, it is the
      // sweep's. Fail closed rather than recording it as one failed invoice and
      // charging the next merchant's card.
      if (err instanceof ChargeGuardReadError) throw err;
      results.push({
        invoiceId: invoice.id,
        outcome: "failed",
        reason: err instanceof Error ? err.message : "charge retry failed",
      });
      console.error(`charge retry failed for billing invoice ${invoice.id}:`, errorMessage(err));
    }
  }
  return results;
}
