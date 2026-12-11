import { eq } from "drizzle-orm";

import {
  accountBillingEligibleCondition,
  getBillableDisputes,
  getBillableRecoveries,
} from "~/db/billable";
import { accounts, getDb } from "~/db";
import { executeMoneyWrite } from "~/lib/money/execute";

import { PLATFORM_CHARGES_ENABLED } from "./charges-switch";
import { ChargeGuardReadError, runChargeRetrySweep, type ChargeRetryDeps } from "./charge-retry";
import {
  buildBillingInvoiceBatch,
  readCommittedInvoice,
  type BillableDisputeLite,
  type BillableRecoveryLite,
} from "./invoice-batch";
import {
  ensurePlatformCustomer,
  lookupPlatformBillingEmail,
  storePlatformCustomer,
} from "./platform-customer";
import {
  createPlatformInvoice,
  buildInvoiceStripeRefUpdate,
  chargeableLines,
  stripeErrorSummary,
  type PlatformInvoiceLineInput,
} from "./stripe-invoice";

import { errorMessage } from "@dustinedwards/site-runtime/log";
import { monthKey } from "@dustinedwards/site-runtime/time";

// The monthly billing run (PRICING.md billing mechanics).
// One invoice per account per currency, its line items FK-linked to their
// evidence (recovered payment / dispute), committed as ONE atomic money-write
// batch through the per-account Durable Object.
//
// Two-layer idempotency:
//   1. billing_invoices.idempotency_key is unique and deterministic per
//      (account, currency, period). A concurrent or repeated run collides on it
//      and the whole batch rolls back (applied=false). The DO storage fast path
//      short-circuits the common repeat before any SQL runs.
//   2. billing_line_items has a unique index per recovered_payment and per
//      dispute, so a recovery/dispute can never be billed twice even across
//      differently-keyed invoices. The billable queries also exclude
//      already-billed rows, so a second run's set is empty by construction.

export interface BillingPeriod {
  periodStart: Date;
  /** Exclusive: the first instant of the current month. */
  periodEnd: Date;
  /** YYYY-MM of the prior calendar month; drives the idempotency key. */
  periodKey: string;
}

/** The prior calendar month relative to `nowMs` (UTC). Pure. */
export function computeBillingPeriod(nowMs: number): BillingPeriod {
  const now = new Date(nowMs);
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth(); // 0-11, current month
  const startY = m === 0 ? y - 1 : y;
  const startM = m === 0 ? 11 : m - 1;
  const periodStart = new Date(Date.UTC(startY, startM, 1));
  return {
    periodStart,
    periodEnd: new Date(Date.UTC(y, m, 1)),
    periodKey: monthKey(periodStart),
  };
}

/**
 * Whether the billing run may attempt a platform charge: a stored platform
 * customer id and at least one Stripe-chargeable line. createPlatformInvoice
 * also throws on either; this skips the network call for the common case. Pure.
 */
export function shouldAttemptPlatformCharge(
  platformCustomerId: string | null,
  lines: PlatformInvoiceLineInput[],
): boolean {
  return Boolean(platformCustomerId) && chargeableLines(lines).length > 0;
}

interface InvoiceRunResult {
  currency: string;
  idempotencyKey: string;
  applied: boolean;
  totalCents: number;
  lineItemCount: number;
  invoiceId: string;
  /**
   * True only when a platform Stripe invoice was actually created for this run.
   */
  charged: boolean;
}
export interface AccountBillingResult {
  accountId: string;
  invoices: InvoiceRunResult[];
  /** Set only when this account's billing threw; the cron alerts on it. */
  error?: string;
}

type SweepRunStatus = "completed" | "aborted";

/**
 * What the charge-retry sweep did, in a shape the cron message can name.
 *
 * A failed invoice is a per-invoice outcome and the sweep carried on to the
 * next one; an abort means the sweep stopped early because it could not read
 * the billing gate, so an unknown number of stranded invoices were never looked
 * at at all.
 */
export interface SweepRunSummary {
  status: SweepRunStatus;
  /**
   * Per-outcome counts of the results the sweep produced. Empty on an abort,
   * which discards its partial results by design.
   */
  tally: Record<string, number>;
  /** Why the sweep stopped. Present only when status is "aborted". */
  abortReason?: string;
}

export interface MonthlyBillingResult {
  accounts: AccountBillingResult[];
  sweep: SweepRunSummary;
}

/**
 * The sweep clause of the cron_run_log message. Pure. ABORTED is shouted
 * because it is the one value that means a silence is not evidence of nothing
 * to do.
 */
export function describeSweepRun(sweep: SweepRunSummary): string {
  if (sweep.status === "aborted") {
    return `sweep ABORTED (${sweep.abortReason ?? "unknown"})`;
  }
  const entries = Object.entries(sweep.tally);
  if (entries.length === 0) return "sweep found nothing stranded";
  return `sweep ${entries.map(([outcome, n]) => `${n} ${outcome}`).join(", ")}`;
}

/**
 * Bills one account for the prior period: reads the billable recoveries + won
 * disputes, groups by currency, and commits one atomic invoice per currency.
 * Returns per-currency results (applied=false means an idempotent no-op).
 *
 * Once an invoice is newly applied, the run attempts a platform Stripe charge
 * only when the account has a platform customer (shouldAttemptPlatformCharge).
 * The charge is a separate try/catch and a separate follow-up write
 * (buildInvoiceStripeRefUpdate), so a Stripe failure never rolls back or reruns
 * the committed ledger.
 */
export async function runAccountBilling(
  env: Env,
  opts: { accountId: string; nowMs: number },
): Promise<AccountBillingResult> {
  const db = getDb(env);
  const { accountId, nowMs } = opts;
  const period = computeBillingPeriod(nowMs);
  const createdAt = new Date(nowMs);

  const [account] = await db
    .select({
      platformStripeCustomerId: accounts.platformStripeCustomerId,
      name: accounts.name,
    })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);
  // Not const: an account billed before it has a platform customer gets one
  // below, and every later currency in this run uses it.
  let platformCustomerId = account?.platformStripeCustomerId ?? null;

  const recoveries = await getBillableRecoveries(db, accountId, nowMs);
  const disputes = await getBillableDisputes(db, accountId, nowMs);

  const currencies = [
    ...new Set([...recoveries.map((r) => r.currency), ...disputes.map((d) => d.currency)]),
  ];

  const invoices: InvoiceRunResult[] = [];
  for (const currency of currencies) {
    const cr: BillableRecoveryLite[] = recoveries
      .filter((r) => r.currency === currency)
      .map((r) => ({
        id: r.id,
        amountCents: r.amountCents,
        refundedCents: r.refundedCents,
      }));
    // The billable query already leaves out an unpriced win; this filter is the
    // same rule restated where the fee is read, so a null can never become a
    // computed number on an invoice.
    const cd: BillableDisputeLite[] = disputes.flatMap((d) =>
      d.currency === currency && d.resolvedFeeCents != null
        ? [
            {
              id: d.id,
              amountCents: d.amountCents,
              resolvedFeeCents: d.resolvedFeeCents,
            },
          ]
        : [],
    );
    if (cr.length === 0 && cd.length === 0) continue;

    const invoiceId = crypto.randomUUID();
    const idempotencyKey = `billing:${accountId}:${currency}:${period.periodKey}`;
    let summary = {
      totalCents: 0,
      lineItemCount: 0,
      lines: [] as PlatformInvoiceLineInput[],
    };
    const { applied } = await executeMoneyWrite(env, {
      accountId,
      idempotencyKey,
      build: (bdb) => {
        const built = buildBillingInvoiceBatch(bdb, {
          invoiceId,
          accountId,
          currency,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd,
          periodKey: period.periodKey,
          idempotencyKey,
          createdAt,
          asOfMs: nowMs,
          recoveries: cr,
          disputes: cd,
        });
        summary = {
          totalCents: built.totalCents,
          lineItemCount: built.lineItemCount,
          lines: built.lines,
        };
        return built.batch;
      },
    });

    // Stripe bills what committed, not what was planned: a guarded line can
    // withdraw itself as it writes, so the committed rows are re-read.
    if (applied) {
      summary = await readCommittedInvoice(db, {
        invoiceId,
        accountId,
        currency,
        periodKey: period.periodKey,
      });
    }

    let charged = false;
    // No brake re-check here, unlike the sweep: refusing the charge now would not
    // un-bill anything, it would only strand the invoice the ledger just committed.
    if (PLATFORM_CHARGES_ENABLED && applied && chargeableLines(summary.lines).length > 0) {
      try {
        if (!platformCustomerId) {
          const createdCustomerId = await ensurePlatformCustomer(env, {
            existingCustomerId: null,
            accountId,
            accountName: account?.name ?? null,
          });
          await storePlatformCustomer(env, accountId, createdCustomerId);
          platformCustomerId = createdCustomerId;
        }
      } catch (err) {
        console.error(
          `platform customer create failed for account ${accountId} invoice ${invoiceId}:`,
          errorMessage(err),
        );
      }
    }
    if (
      PLATFORM_CHARGES_ENABLED &&
      applied &&
      shouldAttemptPlatformCharge(platformCustomerId, summary.lines)
    ) {
      try {
        // platformCustomerId is non-null here (the guard above requires it).
        const result = await createPlatformInvoice(env, {
          platformCustomerId: platformCustomerId as string,
          currency,
          lines: summary.lines,
          billingInvoiceId: invoiceId,
          periodStart: period.periodStart,
          billingEmail: () => lookupPlatformBillingEmail(env, accountId),
        });
        await executeMoneyWrite(env, {
          accountId,
          idempotencyKey: `${idempotencyKey}:stripe-ref`,
          build: (bdb) =>
            buildInvoiceStripeRefUpdate(bdb, {
              billingInvoiceId: invoiceId,
              stripeInvoiceId: result.stripeInvoiceId,
              hostedInvoiceUrl: result.hostedInvoiceUrl,
              status: "finalized",
              now: createdAt,
            }),
        });
        charged = true;
      } catch (err) {
        // The ledger already committed; a Stripe-side failure here never reruns
        // or rolls back the invoice, it stays 'draft' for retry.
        console.error(
          `platform charge failed for account ${accountId} invoice ${invoiceId}:`,
          stripeErrorSummary(err),
        );
      }
    }

    invoices.push({
      currency,
      idempotencyKey,
      applied,
      totalCents: summary.totalCents,
      lineItemCount: summary.lineItemCount,
      invoiceId,
      charged,
    });
  }

  return { accountId, invoices };
}

/**
 * The full monthly run: every billing-eligible account (not exempt, not paused,
 * not a demo account) billed for the prior period. The Cron Trigger's entry point.
 *
 * The charge-dispatch retry sweep runs FIRST, before any new invoice is raised.
 * A committed invoice whose charge never landed is otherwise stranded forever
 * (its own idempotency key blocks re-billing the period), and settling last
 * period's outstanding fee before raising this period's is the order a merchant
 * would expect.
 */
export async function runMonthlyBilling(
  env: Env,
  nowMs: number,
  opts: { sweepDeps?: Partial<ChargeRetryDeps> } = {},
): Promise<MonthlyBillingResult> {
  const db = getDb(env);

  let sweep: SweepRunSummary;
  try {
    const swept = await runChargeRetrySweep(env, nowMs, {
      deps: opts.sweepDeps,
    });
    sweep = {
      status: "completed",
      tally: swept.reduce<Record<string, number>>((acc, r) => {
        acc[r.outcome] = (acc[r.outcome] ?? 0) + 1;
        return acc;
      }, {}),
    };
  } catch (err) {
    // An unreadable guard stops the sweep only. The loop below is still safe: every
    // billable query joins accountBillingEligibleCondition, so a braked account
    // bills nothing, and an unreadable D1 throws into the per-account catch.
    sweep = {
      status: "aborted",
      tally: {},
      abortReason:
        err instanceof ChargeGuardReadError
          ? `billing guard unreadable: ${err.message}`
          : err instanceof Error
            ? err.message
            : "charge retry sweep failed",
    };
    console.error("charge retry sweep aborted:", sweep.abortReason);
  }

  const eligible = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(accountBillingEligibleCondition());

  const results: AccountBillingResult[] = [];
  for (const { id } of eligible) {
    try {
      results.push(await runAccountBilling(env, { accountId: id, nowMs }));
    } catch (err) {
      results.push({
        accountId: id,
        invoices: [],
        error: errorMessage(err),
      });
      console.error(`billing run failed for account ${id}:`, errorMessage(err));
    }
  }
  return { accounts: results, sweep };
}
