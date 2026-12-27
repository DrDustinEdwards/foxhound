// invoice.upcoming and customer.subscription.trial_will_end record expiring-card candidates, judged against the charge
// date. Never sends.

import {
  buildCandidateUpsert,
  expiresBeforeCharge,
  type CandidateInput,
} from "~/lib/cron/expiring-cards";
import { chargePaymentMethodId } from "~/lib/engine/card-change";

import { buildWebhookClaim } from "./batches";
import { connectedStripeFor } from "./connected-reads";
import {
  claimOnly,
  commitBatch,
  type IntentOf,
  type WebhookContext,
  type WebhookOutcome,
  writeOutcome,
} from "./handler-context";
import { errorMessage } from "@dustinedwards/site-runtime/log";

type RenewalIntent = IntentOf<"renewal_card_check">;

/** Before any date is compared. */
type RenewalCharge =
  | {
      kind: "card";
      email: string;
      name: string | null;
      expMonth: number;
      expYear: number;
      brand: string | null;
      last4: string | null;
    }
  | { kind: "no_payment_method"; email: string; name: string | null }
  | { kind: "skip"; reason: string };

/** In card-change.ts's resolution order. */
async function resolveRenewalCharge(
  env: Env,
  connectionId: string,
  intent: RenewalIntent,
): Promise<RenewalCharge> {
  const stripe = await connectedStripeFor(env, connectionId);
  if (!stripe) return { kind: "skip", reason: "no_connection_token" };

  const customer = await stripe.customers.retrieve(intent.customerId);
  if (customer.deleted) return { kind: "skip", reason: "customer_deleted" };
  const email = intent.customerEmail || customer.email;
  // As the nightly scan does.
  if (!email) return { kind: "skip", reason: "no_customer_email" };
  const name = intent.customerName ?? customer.name ?? null;

  const pmId = await chargePaymentMethodId(stripe, {
    invoiceDefault: intent.invoiceDefault,
    subscription: intent.subscription,
    customer,
  });
  if (!pmId) {
    return customer.default_source
      ? { kind: "skip", reason: "legacy_source" }
      : { kind: "no_payment_method", email, name };
  }
  const pm = await stripe.paymentMethods.retrieve(pmId);
  // A bank debit or wallet balance has no expiry to check.
  if (!pm.card?.exp_month || !pm.card?.exp_year) return { kind: "skip", reason: "not_a_card" };
  return {
    kind: "card",
    email,
    name,
    expMonth: pm.card.exp_month,
    expYear: pm.card.exp_year,
    brand: pm.card.brand ?? null,
    last4: pm.card.last4 ?? null,
  };
}

/** Only the trial check records a missing payment method: that first charge never had a card behind it. */
function candidateFor(
  intent: RenewalIntent,
  charge: RenewalCharge,
  now: Date,
): { candidate: Omit<CandidateInput, "accountId" | "connectionId"> } | { reason: string } {
  if (charge.kind === "skip") return { reason: charge.reason };
  const base = {
    stripeCustomerId: intent.customerId,
    customerEmail: charge.email,
    customerName: charge.name,
  };
  if (charge.kind === "no_payment_method") {
    if (intent.source !== "trial_will_end") return { reason: "no_payment_method" };
    return {
      candidate: {
        ...base,
        cardBrand: null,
        cardLast4: null,
        // The trial end month: see the reason column in app/db/schema/recovery.ts.
        expiresMonth: intent.chargeAt.getUTCMonth() + 1,
        expiresYear: intent.chargeAt.getUTCFullYear(),
        reason: "no_payment_method",
      },
    };
  }
  if (!expiresBeforeCharge(charge.expMonth, charge.expYear, now, intent.chargeAt)) {
    return { reason: "card_valid_at_charge" };
  }
  return {
    candidate: {
      ...base,
      cardBrand: charge.brand,
      cardLast4: charge.last4,
      expiresMonth: charge.expMonth,
      expiresYear: charge.expYear,
    },
  };
}

export async function handleRenewalCardCheck(
  ctx: WebhookContext,
  intent: RenewalIntent,
): Promise<WebhookOutcome> {
  const { env, receivedAt, accountId, connectionId, claim } = ctx;
  let charge: RenewalCharge;
  try {
    charge = await resolveRenewalCharge(env, connectionId, intent);
  } catch (err) {
    // A Stripe failure loses one check and never fails the webhook; the nightly scan finds the card again.
    console.error("renewal card check lookup failed:", errorMessage(err));
    charge = { kind: "skip", reason: "stripe_read_failed" };
  }

  const decision = candidateFor(intent, charge, receivedAt);
  if (!("candidate" in decision)) {
    return claimOnly(ctx, decision.reason);
  }

  // One batch, so a replayed event cannot double-write.
  return writeOutcome(
    await commitBatch(ctx, (db) => [
      buildWebhookClaim(db, claim),
      buildCandidateUpsert(db, { accountId, connectionId, ...decision.candidate }, receivedAt),
    ]),
  );
}
