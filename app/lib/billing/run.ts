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

// The monthly billing run: one invoice per account per currency, committed as one atomic money-write batch.
//
// Two layers of idempotency: a deterministic unique billing_invoices.idempotency_key per (account, currency, period),
// and unique indexes per recovered_payment and per dispute on billing_line_items, so nothing is billed twice even
// across differently keyed invoices.

export interface BillingPeriod {
  periodStart: Date;
  /** Exclusive: the first instant of the current month. */
  periodEnd: Date;
  /** YYYY-MM of the prior month. */
  periodKey: string;
}

/** The prior UTC calendar month. */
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

/** createPlatformInvoice also throws on either; this skips the network call. */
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
  /** True only when a Stripe invoice was actually created. */
  charged: boolean;
  /** True when a charge was owed and Stripe was not charged: the invoice stays a draft for the retry sweep. */
  chargeFailed: boolean;
}
export interface AccountBillingResult {
  accountId: string;
  invoices: InvoiceRunResult[];
  /** Set only when this account's billing threw; the cron alerts on it. */
  error?: string;
}

type SweepRunStatus = "completed" | "aborted";

/** A failed invoice does not stop the sweep; an abort does, leaving an unknown number never looked at. */
export interface SweepRunSummary {
  status: SweepRunStatus;
  /** Empty on an abort. */
  tally: Record<string, number>;
  /** Set only when aborted. */
  abortReason?: string;
}

export interface MonthlyBillingResult {
  accounts: AccountBillingResult[];
  sweep: SweepRunSummary;
}

/** ABORTED is shouted: then silence is not evidence of nothing to do. */
export function describeSweepRun(sweep: SweepRunSummary): string {
  if (sweep.status === "aborted") {
    return `sweep ABORTED (${sweep.abortReason ?? "unknown"})`;
  }
  const entries = Object.entries(sweep.tally);
  if (entries.length === 0) return "sweep found nothing stranded";
  return `sweep ${entries.map(([outcome, n]) => `${n} ${outcome}`).join(", ")}`;
}

/**
 * applied=false is an idempotent no-op. The platform charge is a separate try/catch and write after the ledger
 * commits, so a Stripe failure never rolls back or reruns it.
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
  // Not const: a customer created below serves every later currency.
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
    // Restated where the fee is read, so a null can never become a computed number on an invoice.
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

    // A guarded line can withdraw itself as it writes, so bill what committed.
    if (applied) {
      summary = await readCommittedInvoice(db, {
        invoiceId,
        accountId,
        currency,
        periodKey: period.periodKey,
      });
    }

    let charged = false;
    const chargeDue =
      PLATFORM_CHARGES_ENABLED && applied && chargeableLines(summary.lines).length > 0;
    // No brake re-check, unlike the sweep: refusing now would only strand the invoice just committed.
    if (chargeDue) {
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
        // The invoice stays 'draft' for retry.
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
      chargeFailed: chargeDue && !charged,
    });
  }

  return { accountId, invoices };
}

/**
 * The Cron Trigger's entry point. The retry sweep runs first: an invoice whose charge never landed is otherwise
 * stranded (its idempotency key blocks re-billing), and last period's fee should settle before this one is raised.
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
    // Stops the sweep only. The loop is still safe: billable queries join accountBillingEligibleCondition, so a braked
    // account bills nothing.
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
