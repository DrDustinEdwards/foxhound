import { eq } from "drizzle-orm";
import type Stripe from "stripe";

import { getDb, stripeConnections } from "~/db";
import { readOverdueInvoice } from "~/lib/billing/overdue";
import { stripeForConnection } from "~/lib/stripe/connection-client";
import { connectionCredentialColumns } from "~/lib/stripe/connections.server";

import { buildEvidenceFacts, draftDisputeEvidence, withStripeFacts } from "./evidence";
import { readDisputeProductDescription, readDisputeSettings } from "./queries.server";
import type { DisputeIntakeInput } from "~/lib/webhooks/dispute-batches";
import { resolveDisputedRecovery } from "~/lib/webhooks/lookups";
import {
  calculateTriage,
  contextEvidenceFields,
  type DisputeContext,
  type DisputeContextColumns,
  disputeContextColumns,
  emptyDisputeContext,
} from "./triage";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { invoicePurchase, purchaseName } from "~/lib/recovery/purchase";
import { asId } from "~/lib/stripe/ids";
import { invoiceIdOfPaymentIntent } from "~/lib/stripe/invoice-charge";
import { stripeDate } from "~/lib/stripe/time";
import { type EvidenceField, stagedEvidenceOf } from "./stripe-dispute";

function formatBillingAddress(billing: Stripe.Address | null | undefined): string | null {
  if (!billing) return null;
  const parts = [
    billing.line1,
    billing.line2,
    billing.city,
    [billing.state, billing.postal_code].filter(Boolean).join(" "),
    billing.country,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

function combineAvs(
  card: Stripe.Charge.PaymentMethodDetails.Card | null | undefined,
): string | null {
  const line1 = card?.checks?.address_line1_check ?? null;
  const zip = card?.checks?.address_postal_code_check ?? null;
  if (!line1 && !zip) return null;
  return `line1:${line1 ?? "n/a"} zip:${zip ?? "n/a"}`;
}

/** Prior charges read for evidence, and how many are listed in it. */
const PRIOR_CHARGES_CAP = 500;
const PRIOR_CHARGES_LISTED = 20;

/** What the disputed payment was for. Left empty when Stripe cannot say: another subscription is no evidence. */
async function readPurchase(
  stripe: Stripe,
  charge: Stripe.Charge,
  context: DisputeContext,
): Promise<void> {
  try {
    const paymentIntentId = asId(charge.payment_intent);
    const invoiceId = paymentIntentId
      ? await invoiceIdOfPaymentIntent(stripe, paymentIntentId)
      : null;
    if (!invoiceId) {
      context.purchase = purchaseName({ lines: [charge.description] });
      return;
    }
    const invoice = await stripe.invoices.retrieve(invoiceId, {
      expand: ["parent.subscription_details.subscription"],
    });
    context.purchase = invoicePurchase(invoice);
    const sub = invoice.parent?.subscription_details?.subscription;
    if (!sub || typeof sub === "string") return;
    context.subscriptionJson = {
      id: sub.id,
      status: sub.status,
      start_date: stripeDate(sub.start_date)?.toISOString() ?? null,
      canceled_at: stripeDate(sub.canceled_at)?.toISOString() ?? null,
      plan_amount: sub.items.data[0]?.price?.unit_amount ?? null,
    };
  } catch (err) {
    logEvent("dispute_context_purchase_read_failed", { error: err }, { level: "warn" });
  }
}

/** Read the context with a connected-account client. Exported for tests. */
export async function fetchDisputeContextWith(
  stripe: Stripe,
  input: { stripeDisputeId: string; chargeId: string; customerId: string | null },
): Promise<DisputeContext> {
  const context = emptyDisputeContext(input.customerId);

  try {
    const dispute = (await stripe.disputes.retrieve(input.stripeDisputeId)) as Stripe.Dispute & {
      smart_disputes?: { status?: string | null } | null;
    };
    context.stagedEvidence = stagedEvidenceOf(dispute);
    context.smartDisputesStatus = dispute.smart_disputes?.status ?? null;
  } catch (err) {
    console.error("dispute context: disputes.retrieve failed", errorMessage(err));
  }

  let charge: Stripe.Charge;
  try {
    charge = await stripe.charges.retrieve(input.chargeId);
    const card = charge.payment_method_details?.card;
    context.customerName = charge.billing_details?.name ?? null;
    context.customerEmail = charge.billing_details?.email ?? charge.receipt_email ?? null;
    context.billingAddress = formatBillingAddress(charge.billing_details?.address);
    context.customerIp = (charge.metadata?.ip as string | undefined) ?? null;
    context.avsResult = combineAvs(card);
    context.cvvResult = card?.checks?.cvc_check ?? null;
    context.radarRiskScore = charge.outcome?.risk_score ?? null;
    context.radarRiskLevel = charge.outcome?.risk_level ?? null;
    context.threeDSecure = card?.three_d_secure?.result ?? null;
    context.serviceDate = stripeDate(charge.created);
    context.customerId =
      input.customerId ??
      (typeof charge.customer === "string" ? charge.customer : (charge.customer?.id ?? null));
    await readPurchase(stripe, charge, context);
  } catch (err) {
    console.error("dispute context: charges.retrieve failed", errorMessage(err));
    return context;
  }

  const customerId = context.customerId;
  if (!customerId) return context;

  // A Billing charge often lacks billing details; the customer record has them.
  if (!context.customerName || !context.customerEmail) {
    try {
      const customer = await stripe.customers.retrieve(customerId);
      if (!customer.deleted) {
        context.customerName ??= customer.name ?? null;
        context.customerEmail ??= customer.email ?? null;
      }
    } catch (err) {
      logEvent("dispute_context_customer_read_failed", { error: err }, { level: "warn" });
    }
  }

  try {
    // What the customer paid before the disputed charge and kept: in its currency, so the count and the total are of the
    // same payments, and none still uncaptured, refunded in full or disputed. The whole history up to a cap, since long
    // tenure is the strongest evidence; the list keeps the newest.
    const historic: Stripe.Charge[] = [];
    for await (const c of stripe.charges.list({
      customer: customerId,
      created: { lt: charge.created },
      limit: 100,
    })) {
      const kept = c.status === "succeeded" && c.captured && !c.refunded && !c.disputed;
      if (kept && c.currency === charge.currency) historic.push(c);
      if (historic.length >= PRIOR_CHARGES_CAP) break;
    }
    context.priorChargesCount = historic.length;
    context.priorChargesTotal = historic.reduce((sum, c) => sum + c.amount - c.amount_refunded, 0);
    context.priorChargesJson = historic.slice(0, PRIOR_CHARGES_LISTED).map((c) => ({
      date: stripeDate(c.created).toISOString(),
      amount: c.amount,
      currency: c.currency,
      status: c.status,
    }));
  } catch (err) {
    console.error("dispute context: charges.list failed", errorMessage(err));
  }

  return context;
}

/** Read with the connection's token. A missing or undecryptable token yields the empty context. */
async function fetchDisputeContext(
  env: Env,
  connectionId: string,
  input: { stripeDisputeId: string; chargeId: string; customerId: string | null },
): Promise<DisputeContext> {
  try {
    const [row] = await getDb(env)
      .select(connectionCredentialColumns)
      .from(stripeConnections)
      .where(eq(stripeConnections.id, connectionId))
      .limit(1);
    const stripe = await stripeForConnection(env, row);
    if (!stripe) return emptyDisputeContext(input.customerId);
    return await fetchDisputeContextWith(stripe, input);
  } catch (err) {
    console.error("dispute context: connection read failed", errorMessage(err));
    return emptyDisputeContext(input.customerId);
  }
}

interface DisputeIntakeContext {
  context: DisputeContext;
  columns: DisputeContextColumns;
  /** Stripe-read evidence fields, ahead of the grounded draft's. */
  evidence: EvidenceField[];
}

async function readDisputeIntakeContext(
  env: Env,
  input: {
    accountId: string;
    connectionId: string;
    stripeDisputeId: string;
    chargeId: string;
    customerId: string | null;
    amountCents: number;
    currency: string;
    reason: string;
  },
): Promise<DisputeIntakeContext> {
  const context = await fetchDisputeContext(env, input.connectionId, input);
  const shipsPhysical = await readDisputeSettings(getDb(env), input.accountId).then(
    (s) => s.shipsPhysical,
    () => false,
  );
  const triage = calculateTriage(context, input, shipsPhysical);
  return {
    context,
    columns: disputeContextColumns(context, triage),
    evidence: contextEvidenceFields(context),
  };
}

/** The Stripe-read fields first, then the draft's, one per field name, none that the dispute already holds. */
function mergeEvidence(
  staged: EvidenceField[],
  read: EvidenceField[],
  drafted: EvidenceField[],
): EvidenceField[] {
  const seen = new Set(staged.map((f) => f.fieldName));
  return [...read, ...drafted].filter((f) => !seen.has(f.fieldName) && seen.add(f.fieldName));
}

/**
 * What a dispute takes in at import or redraft: the recovery its charge came from, Stripe's record of charge and
 * customer, and a grounded evidence draft. `customerId` is used when no recovery names one.
 */
export async function readDisputeIntake(
  env: Env,
  input: {
    accountId: string;
    connectionId: string;
    stripeDisputeId: string;
    chargeId: string;
    paymentIntentId: string | null;
    customerId: string | null;
    amountCents: number;
    currency: string;
    reason: string;
    /** When the dispute was opened: one opened while the merchant's bill was overdue is recorded with no draft. */
    createdAt: Date;
  },
): Promise<
  Pick<
    DisputeIntakeInput,
    | "stripeCustomerId"
    | "customerEmail"
    | "customerName"
    | "linkedFailedPaymentId"
    | "evidence"
    | "stagedEvidence"
    | "contextColumns"
  >
> {
  const { accountId, stripeDisputeId } = input;
  const linked = await resolveDisputedRecovery(
    env,
    accountId,
    input.connectionId,
    input.paymentIntentId,
  );
  const stripeContext = await readDisputeIntakeContext(env, {
    ...input,
    customerId: linked?.failedPayment.stripeCustomerId ?? input.customerId,
  });
  const facts = withStripeFacts(
    buildEvidenceFacts(
      linked?.failedPayment ?? null,
      linked?.emails ?? [],
      await readDisputeProductDescription(getDb(env), accountId),
    ),
    stripeContext.context,
    input.currency,
  );
  return {
    stripeCustomerId: linked?.failedPayment.stripeCustomerId ?? stripeContext.context.customerId,
    customerEmail: linked?.failedPayment.customerEmail ?? stripeContext.context.customerEmail,
    customerName: linked?.failedPayment.customerName ?? stripeContext.context.customerName,
    linkedFailedPaymentId: linked?.failedPayment.id ?? null,
    stagedEvidence: stripeContext.context.stagedEvidence ?? [],
    evidence: mergeEvidence(
      stripeContext.context.stagedEvidence ?? [],
      stripeContext.evidence,
      (await readOverdueInvoice(getDb(env), accountId, input.createdAt))
        ? []
        : await draftDisputeEvidence(env, facts, {
            source: "dispute_evidence",
            accountId,
            relatedId: stripeDisputeId,
          }),
    ),
    contextColumns: stripeContext.columns,
  };
}
