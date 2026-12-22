import { inList } from "@dustinedwards/site-runtime/d1";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";

import {
  customerContext,
  type Db,
  deletedCustomers,
  earlyFraudWarnings,
  emailSends,
  expiringCardAlerts,
  failedPayments,
  getDb,
  healthScoreHistory,
  intelligenceReports,
  type MoneyWriteBatch,
  predictions,
  recoverySteps,
  subscriptionChanges,
  webhookEvents,
  winBackSequences,
  winBackSteps,
} from "~/db";
import {
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_CANCELLED,
  FAILED_PAYMENT_STATUS_STRIPE_RETRYING,
  FAILED_PAYMENT_STATUS_WAITING,
} from "~/lib/constants";
import { hashRecipient } from "~/lib/email/dispatch";
import { narrativeWithCustomerIds } from "~/lib/intelligence/narrative";
import { PAYER_COLUMNS_ERASED, STEP_TEXT_ERASED } from "~/lib/recovery/payer-erasure";
import { WINBACK_STATUS } from "~/lib/recovery/winback";

import { buildWebhookClaim } from "./batches";
import {
  commitBatch,
  type IntentOf,
  type WebhookContext,
  type WebhookOutcome,
  writeOutcome,
} from "./handler-context";

// customer.deleted: the merchant deleted a customer in Stripe, which is how they erase a person. Everything Foxhound
// was still going to send that person stops, and what it holds about them goes.
//   - Kept: the payments, steps and recoveries themselves, by Stripe id, with their amounts, dates, results and clicks.
//     They are the merchant's history and the evidence for Foxhound's fee, and name nobody.
//   - Kept: an opt-out or bounce, which is what stops the address being written to again.
//   - Not touched: disputes and their evidence, which the merchant may still have to answer with.

/** The merchant deleted this customer, so nothing about them may be written. */
export async function isDeletedCustomer(
  env: Env,
  accountId: string,
  stripeCustomerId: string,
): Promise<boolean> {
  const [row] = await getDb(env)
    .select({ id: deletedCustomers.id })
    .from(deletedCustomers)
    .where(
      and(
        eq(deletedCustomers.accountId, accountId),
        eq(deletedCustomers.stripeCustomerId, stripeCustomerId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** The names and addresses Foxhound holds for the customer, which the rows keyed by neither id are found with. */
async function knownIdentity(db: Db, accountId: string, customerId: string) {
  const of = <
    T extends typeof failedPayments | typeof winBackSequences | typeof expiringCardAlerts,
  >(
    table: T,
  ) =>
    db
      .selectDistinct({ email: table.customerEmail, name: table.customerName })
      .from(table)
      .where(and(eq(table.accountId, accountId), eq(table.stripeCustomerId, customerId)));
  const rows = (
    await Promise.all([
      of(failedPayments),
      of(winBackSequences),
      of(expiringCardAlerts),
      db
        .select({ email: customerContext.customerEmail, name: customerContext.customerName })
        .from(customerContext)
        .where(
          and(
            eq(customerContext.accountId, accountId),
            eq(customerContext.stripeCustomerId, customerId),
          ),
        ),
    ])
  ).flat();
  return {
    emails: rows.flatMap((r) => (r.email ? [r.email] : [])),
    names: [...new Set(rows.flatMap((r) => (r.name ? [r.name] : [])))],
  };
}

export async function handleCustomerDeleted(
  ctx: WebhookContext,
  intent: IntentOf<"customer_deleted">,
): Promise<WebhookOutcome> {
  const { env, accountId, claim, receivedAt } = ctx;
  const { customerId } = intent;
  const db = getDb(env);
  const known = await knownIdentity(db, accountId, customerId);
  const emails = [...known.emails, ...(intent.customerEmail ? [intent.customerEmail] : [])];
  const recipientHashes = [...new Set(await Promise.all(emails.map(hashRecipient)))];
  const names = [
    ...new Set([...known.names, ...(intent.customerName ? [intent.customerName] : [])]),
  ];
  const reports = (
    await db
      .select({ id: intelligenceReports.id, narrative: intelligenceReports.narrative })
      .from(intelligenceReports)
      .where(eq(intelligenceReports.accountId, accountId))
  ).flatMap((report) => {
    const narrative = narrativeWithCustomerIds(
      report.narrative,
      names.map((customerName) => ({ stripeCustomerId: customerId, customerName })),
    );
    return narrative === report.narrative ? [] : [{ id: report.id, narrative }];
  });

  return writeOutcome(
    await commitBatch(ctx, (tx) => [
      // The event itself is the customer's record, so only its id is kept.
      buildWebhookClaim(tx, { ...claim, payload: {} }),
      ...buildCustomerErasure(tx, {
        accountId,
        customerId,
        recipientHashes,
        reports,
        now: receivedAt,
      }),
    ]),
  );
}

function buildCustomerErasure(
  db: Db,
  input: {
    accountId: string;
    customerId: string;
    recipientHashes: string[];
    /** Reports that named the customer, rewritten with their Stripe id. */
    reports: { id: string; narrative: string }[];
    now: Date;
  },
): MoneyWriteBatch {
  const { accountId, customerId, now } = input;
  const paymentsOf = and(
    eq(failedPayments.accountId, accountId),
    eq(failedPayments.stripeCustomerId, customerId),
  );
  const sequencesOf = and(
    eq(winBackSequences.accountId, accountId),
    eq(winBackSequences.stripeCustomerId, customerId),
  );
  const paymentIds = db.select({ id: failedPayments.id }).from(failedPayments).where(paymentsOf);
  const sequenceIds = db
    .select({ id: winBackSequences.id })
    .from(winBackSequences)
    .where(sequencesOf);
  const cancelled = { result: FAILED_PAYMENT_STATUS_CANCELLED };

  return [
    db
      .insert(deletedCustomers)
      .values({ accountId, stripeCustomerId: customerId, deletedAt: now })
      .onConflictDoNothing(),

    // Stop.
    db
      .update(failedPayments)
      .set({ status: FAILED_PAYMENT_STATUS_CANCELLED, resolvedAt: now })
      .where(
        and(
          paymentsOf,
          inArray(failedPayments.status, [
            FAILED_PAYMENT_STATUS_ACTIVE,
            FAILED_PAYMENT_STATUS_WAITING,
            FAILED_PAYMENT_STATUS_STRIPE_RETRYING,
          ]),
        ),
      ),
    db
      .update(recoverySteps)
      .set(cancelled)
      .where(
        and(
          inArray(recoverySteps.failedPaymentId, paymentIds),
          isNull(recoverySteps.executedAt),
          isNull(recoverySteps.result),
        ),
      ),
    db
      .update(winBackSteps)
      .set(cancelled)
      .where(
        and(
          inArray(winBackSteps.winBackSequenceId, sequenceIds),
          isNull(winBackSteps.executedAt),
          isNull(winBackSteps.result),
        ),
      ),
    db
      .update(winBackSequences)
      .set({
        status: WINBACK_STATUS.RESOLVED,
        resolvedAt: sql`coalesce(${winBackSequences.resolvedAt}, ${now.getTime()})`,
      })
      .where(and(sequencesOf, ne(winBackSequences.status, WINBACK_STATUS.REACTIVATED))),

    // Erase.
    db.update(failedPayments).set(PAYER_COLUMNS_ERASED).where(paymentsOf),
    db
      .update(recoverySteps)
      .set(STEP_TEXT_ERASED)
      .where(inArray(recoverySteps.failedPaymentId, paymentIds)),
    db.update(winBackSequences).set({ customerEmail: "", customerName: null }).where(sequencesOf),
    db
      .update(winBackSteps)
      .set({ aiSubject: null, aiBodyHtml: null, lastAttemptError: null })
      .where(inArray(winBackSteps.winBackSequenceId, sequenceIds)),
    db
      .delete(expiringCardAlerts)
      .where(
        and(
          eq(expiringCardAlerts.accountId, accountId),
          eq(expiringCardAlerts.stripeCustomerId, customerId),
        ),
      ),
    ...(input.recipientHashes.length > 0
      ? [
          db
            .update(emailSends)
            .set({ recipientHash: null, error: null })
            .where(
              and(
                eq(emailSends.accountId, accountId),
                inList(emailSends.recipientHash, input.recipientHashes),
              ),
            ),
        ]
      : []),
    db
      .update(earlyFraudWarnings)
      .set({ customerEmail: null, customerName: null })
      .where(
        and(
          eq(earlyFraudWarnings.accountId, accountId),
          eq(earlyFraudWarnings.stripeCustomerId, customerId),
        ),
      ),
    // History points at the context row, so it goes first.
    ...[healthScoreHistory, predictions, subscriptionChanges, customerContext].map((table) =>
      db
        .delete(table)
        .where(and(eq(table.accountId, accountId), eq(table.stripeCustomerId, customerId))),
    ),
    ...input.reports.map((report) =>
      db
        .update(intelligenceReports)
        .set({ narrative: report.narrative })
        .where(eq(intelligenceReports.id, report.id)),
    ),
    // The stored Stripe events about them. The claim rows stay: they are what stops a redelivery being handled twice.
    db
      .update(webhookEvents)
      .set({ payload: {} })
      .where(
        and(
          eq(webhookEvents.accountId, accountId),
          sql`instr(${webhookEvents.payload}, ${customerId}) > 0`,
        ),
      ),
  ];
}
