// The per-account scrub statements for account deletion: what is deleted, what
// is anonymized, and the evidence a billed fee or recovery keeps.

import { and, eq, exists, inArray, isNotNull, isNull, not, or, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { PAYER_COLUMNS_ERASED, STEP_TEXT_ERASED } from "~/lib/recovery/payer-erasure";
import { suppressionAccount } from "~/lib/email/suppression";
import { NO_SENDER_DOMAIN } from "~/lib/settings/sender-domain";
import {
  type Db,
  accountEvents,
  accountMembers,
  accounts,
  aiCalls,
  alertHistory,
  alerts,
  apiKeys,
  auditDigestRuns,
  auditRuns,
  billingLineItems,
  customerContext,
  deletedCustomers,
  disputeApprovals,
  disputeBalanceTransactions,
  disputeEvidence,
  disputes,
  earlyFraudWarnings,
  emailSends,
  emailSuppressions,
  engagementEvents,
  eventDeliveries,
  expiringCardAlerts,
  failedPayments,
  healthScoreHistory,
  integrations,
  intelligenceReports,
  mcpCalls,
  mrrSnapshots,
  oauthAuthorizationCodes,
  oauthGrants,
  predictions,
  recoveredPayments,
  recoverySteps,
  stripeAppUsers,
  stripeConnections,
  subscriptionChanges,
  webhookEvents,
  winBackSequences,
  winBackSteps,
} from "~/db";

// What counts as fee evidence. Each is a correlated EXISTS on the outer row's
// column, which is false (never NULL) when that column is NULL.

function paymentRecovered(db: Db, failedPaymentId: AnySQLiteColumn): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(recoveredPayments)
      .where(eq(recoveredPayments.failedPaymentId, failedPaymentId)),
  );
}

/**
 * A recovery step is evidence when its payment was recovered: the steps are the
 * actions the attribution chose between (PRICING.md, "action -> recovery ->
 * fee"), so every step of a recovered payment is kept, not only the credited
 * one.
 */
function stepKept(db: Db, stepId: AnySQLiteColumn): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(recoverySteps)
      .innerJoin(
        recoveredPayments,
        eq(recoveredPayments.failedPaymentId, recoverySteps.failedPaymentId),
      )
      .where(eq(recoverySteps.id, stepId)),
  );
}

function sendKept(db: Db, sendId: AnySQLiteColumn): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(emailSends)
      .innerJoin(recoverySteps, eq(recoverySteps.id, emailSends.recoveryStepId))
      .innerJoin(
        recoveredPayments,
        eq(recoveredPayments.failedPaymentId, recoverySteps.failedPaymentId),
      )
      .where(eq(emailSends.id, sendId)),
  );
}

function disputeBilled(db: Db, disputeId: AnySQLiteColumn): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(billingLineItems)
      .where(eq(billingLineItems.disputeId, disputeId)),
  );
}

/**
 * The statements that delete one owned account's personal data, in foreign-key
 * order. Pure: compiles without a database.
 */
export function buildAccountScrubStatements(
  db: Db,
  accountId: string,
  now: Date,
): BatchItem<"sqlite">[] {
  const nowMs = now.getTime();

  // The account's own rows in tables whose account_id is nullable, reached
  // through their parent as well, so a row written without its account id is
  // still found and cannot block its parent's delete.
  const stepsOfAccount = db
    .select({ id: recoverySteps.id })
    .from(recoverySteps)
    .where(eq(recoverySteps.accountId, accountId));
  const sequencesOfAccount = db
    .select({ id: winBackSequences.id })
    .from(winBackSequences)
    .where(eq(winBackSequences.accountId, accountId));
  const winBackStepsOfAccount = db
    .select({ id: winBackSteps.id })
    .from(winBackSteps)
    .where(
      or(
        eq(winBackSteps.accountId, accountId),
        inArray(winBackSteps.winBackSequenceId, sequencesOfAccount),
      ),
    );
  const sendOfAccount = or(
    eq(emailSends.accountId, accountId),
    inArray(emailSends.recoveryStepId, stepsOfAccount),
    inArray(emailSends.winBackStepId, winBackStepsOfAccount),
  ) as SQL;
  const sendsOfAccount = db.select({ id: emailSends.id }).from(emailSends).where(sendOfAccount);
  const engagementOfAccount = or(
    eq(engagementEvents.accountId, accountId),
    inArray(engagementEvents.recoveryStepId, stepsOfAccount),
    inArray(engagementEvents.emailSendId, sendsOfAccount),
  ) as SQL;
  // A won dispute Foxhound submitted: kept, with its approval, when it was approved.
  const wonSubmission = and(eq(disputes.state, "resolved_won"), isNotNull(disputes.submittedAt));

  return [
    // First, so nothing below is told to a tool; they come before the keys that made them.
    db.delete(eventDeliveries).where(eq(eventDeliveries.accountId, accountId)),
    db.delete(accountEvents).where(eq(accountEvents.accountId, accountId)),
    db.delete(integrations).where(eq(integrations.accountId, accountId)),

    db
      .update(accounts)
      .set({
        name: null,
        notificationEmail: null,
        slackWebhookUrl: null,
        digestEmail: null,
        mrrEstimateCents: null,
        merchantIndustry: null,
        primaryCustomerType: null,
        merchantMrrSelfReported: null,
        disputeProductDescription: null,
        disputeShipsPhysical: null,
        // The standing approval names the owner by email and user id.
        disputeAutoSubmit: null,
        disputeAutoSubmitByUserId: null,
        disputeAutoSubmitByEmail: null,
        disputeAutoSubmitAt: null,
        // Owed from this write, so files a failed delete leaves are retried nightly (evidence-retention.server.ts).
        evidenceCleanupPendingAt: now,
        liveSendsEnabled: false,
        // The cancel stamp, kept if the account was already canceled so the
        // date the merchant actually canceled is not overwritten.
        cancelledAt: sql`coalesce(${accounts.cancelledAt}, ${nowMs})`,
        deletedAt: sql`coalesce(${accounts.deletedAt}, ${nowMs})`,
      })
      .where(eq(accounts.id, accountId)),

    // After the account is marked deleted, which is what lets the table's trigger release rows under 90 days old. The
    // log holds the arguments a merchant's tools sent, their customers' details among them.
    db.delete(mcpCalls).where(eq(mcpCalls.accountId, accountId)),
    // Which Stripe Dashboard user is which sign-in: about people, and of no use once the account is empty.
    db.delete(stripeAppUsers).where(eq(stripeAppUsers.accountId, accountId)),

    // The Stripe connection stays, as the kept rows point at it; disconnected,
    // and the token and every merchant-written field cleared.
    db
      .update(stripeConnections)
      .set({
        stripeAccessToken: null,
        stripePublishableKey: null,
        name: null,
        senderName: null,
        ...NO_SENDER_DOMAIN,
        replyToEmail: null,
        updatePageUrl: null,
        brandVoice: null,
        brandVoiceSoft: null,
        brandVoiceExpired: null,
        brandVoiceNetwork: null,
        brandVoiceFraud: null,
        brandVoiceSamples: null,
        // A connection live until now owes its revoke from this write (disconnectedColumns).
        deauthorizeFailedAt: sql`case when ${stripeConnections.disconnectedAt} is null then ${nowMs} else ${stripeConnections.deauthorizeFailedAt} end`,
        disconnectedAt: sql`coalesce(${stripeConnections.disconnectedAt}, ${nowMs})`,
      })
      .where(eq(stripeConnections.accountId, accountId)),

    db
      .delete(engagementEvents)
      .where(
        and(
          engagementOfAccount,
          not(
            or(
              stepKept(db, engagementEvents.recoveryStepId),
              sendKept(db, engagementEvents.emailSendId),
            ) as SQL,
          ),
        ),
      ),
    db.update(engagementEvents).set({ targetUrl: null }).where(engagementOfAccount),
    db.delete(emailSends).where(and(sendOfAccount, not(stepKept(db, emailSends.recoveryStepId)))),
    db.update(emailSends).set({ recipientHash: null, error: null }).where(sendOfAccount),

    db.delete(winBackSteps).where(inArray(winBackSteps.id, winBackStepsOfAccount)),
    db.delete(winBackSequences).where(eq(winBackSequences.accountId, accountId)),

    // Deleted before the failed payments a warning can point at.
    db.delete(earlyFraudWarnings).where(eq(earlyFraudWarnings.accountId, accountId)),

    db
      .delete(recoverySteps)
      .where(
        and(
          eq(recoverySteps.accountId, accountId),
          not(paymentRecovered(db, recoverySteps.failedPaymentId)),
        ),
      ),
    db.update(recoverySteps).set(STEP_TEXT_ERASED).where(eq(recoverySteps.accountId, accountId)),
    db
      .delete(failedPayments)
      .where(
        and(eq(failedPayments.accountId, accountId), not(paymentRecovered(db, failedPayments.id))),
      ),
    db
      .update(failedPayments)
      .set({ ...PAYER_COLUMNS_ERASED, planName: null })
      .where(eq(failedPayments.accountId, accountId)),

    db.delete(expiringCardAlerts).where(eq(expiringCardAlerts.accountId, accountId)),
    db.delete(deletedCustomers).where(eq(deletedCustomers.accountId, accountId)),
    // A bounce or complaint is kept as a bare suppression (address and time), cut loose from the account, so the address stays suppressed platform-wide. An opt-out is kept with its account's id, here and in email_opt_outs: it speaks for that account alone, and still binds the merchant if they link again. Rows that suppress nothing (suppressed_at null) go.
    db
      .update(emailSuppressions)
      .set({ accountId: suppressionAccount, token: "" })
      .where(
        and(eq(emailSuppressions.accountId, accountId), isNotNull(emailSuppressions.suppressedAt)),
      ),
    db
      .delete(emailSuppressions)
      .where(
        and(eq(emailSuppressions.accountId, accountId), isNull(emailSuppressions.suppressedAt)),
      ),

    // A dispute that was billed, or is billable (won, submitted by Foxhound,
    // approved: app/db/billable.ts's predicate without the run date), is kept
    // with its approval. Drafts, open and lost disputes are not.
    db.delete(disputeEvidence).where(eq(disputeEvidence.accountId, accountId)),
    // Stripe's own balance transactions for the disputes: Stripe's ledger, not
    // evidence of a Foxhound fee (the kept dispute row is).
    db
      .delete(disputeBalanceTransactions)
      .where(eq(disputeBalanceTransactions.accountId, accountId)),
    db.delete(disputeApprovals).where(
      and(
        eq(disputeApprovals.accountId, accountId),
        not(disputeBilled(db, disputeApprovals.disputeId)),
        not(
          exists(
            db
              .select({ one: sql`1` })
              .from(disputes)
              .where(and(eq(disputes.id, disputeApprovals.disputeId), wonSubmission)),
          ),
        ),
      ),
    ),
    db
      .update(disputeApprovals)
      .set({ approvedByEmail: null, approvedByUserId: null })
      .where(eq(disputeApprovals.accountId, accountId)),
    db.delete(disputes).where(
      and(
        eq(disputes.accountId, accountId),
        not(disputeBilled(db, disputes.id)),
        not(
          and(
            wonSubmission,
            exists(
              db
                .select({ one: sql`1` })
                .from(disputeApprovals)
                .where(eq(disputeApprovals.disputeId, disputes.id)),
            ),
          ) as SQL,
        ),
      ),
    ),
    db
      .update(disputes)
      .set({
        customerEmail: null,
        customerName: null,
        customerId: null,
        customerIp: null,
        billingAddress: null,
        avsResult: null,
        cvvResult: null,
        radarRiskScore: null,
        radarRiskLevel: null,
        threeDSecure: null,
        priorChargesCount: null,
        priorChargesTotal: null,
        priorChargesJson: null,
        subscriptionJson: null,
        recoveryEmailsJson: null,
        structuredEvidenceJson: null,
        aiResponseText: null,
        triageRecommendation: null,
        triageConfidence: null,
        triageReasoning: null,
        submittedBy: null,
        shippingTrackingNumber: null,
        shippingCarrier: null,
        shippingDate: null,
      })
      .where(eq(disputes.accountId, accountId)),

    db.delete(healthScoreHistory).where(eq(healthScoreHistory.accountId, accountId)),
    db.delete(customerContext).where(eq(customerContext.accountId, accountId)),
    db.delete(predictions).where(eq(predictions.accountId, accountId)),
    db.delete(subscriptionChanges).where(eq(subscriptionChanges.accountId, accountId)),
    db.delete(mrrSnapshots).where(eq(mrrSnapshots.accountId, accountId)),
    db.delete(intelligenceReports).where(eq(intelligenceReports.accountId, accountId)),
    db.delete(alertHistory).where(eq(alertHistory.accountId, accountId)),
    db.delete(alerts).where(eq(alerts.accountId, accountId)),
    db.delete(auditRuns).where(eq(auditRuns.accountId, accountId)),
    db.delete(auditDigestRuns).where(eq(auditDigestRuns.accountId, accountId)),
    db.delete(aiCalls).where(eq(aiCalls.accountId, accountId)),

    // An OAuth grant points at the api_keys row that is its access token, so
    // the grants go first, then the codes, then the keys.
    db.delete(oauthGrants).where(eq(oauthGrants.accountId, accountId)),
    db.delete(oauthAuthorizationCodes).where(eq(oauthAuthorizationCodes.accountId, accountId)),
    db.delete(apiKeys).where(eq(apiKeys.accountId, accountId)),
    // The claim row stays (its stripe_event_id is what stops a redelivered
    // event being processed twice); the Stripe payload, full of customer
    // details, goes.
    db
      .update(webhookEvents)
      .set({ payload: {}, errorMessage: null })
      .where(eq(webhookEvents.accountId, accountId)),
    db.delete(accountMembers).where(eq(accountMembers.accountId, accountId)),
  ];
}
