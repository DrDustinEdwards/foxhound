import { and, asc, desc, eq, isNull } from "drizzle-orm";
import type Stripe from "stripe";

import type { Db, MoneyWriteBatch } from "~/db";
import { accountMembers, accounts, getDb, stripeConnections, user } from "~/db";
import { MEMBER_ROLE, MEMBER_STATUS } from "~/lib/auth/roles";
import { executeMoneyWrite } from "~/lib/money/execute";
import { getStripe } from "~/lib/stripe/client";
import { asId } from "~/lib/stripe/ids";

import { stripeErrorSummary } from "./stripe-invoice";
import { errorMessage } from "@dustinedwards/site-runtime/log";

// Billing setup. The merchant is a Customer on Foxhound's own Stripe account, never charged through their connected
// account.

function buildPlatformCustomerUpdate(
  db: Db,
  input: { accountId: string; platformStripeCustomerId: string },
): MoneyWriteBatch {
  return [
    db
      .update(accounts)
      .set({ platformStripeCustomerId: input.platformStripeCustomerId })
      .where(eq(accounts.id, input.accountId)),
  ];
}

/**
 * Rides the money-write DO. Every caller shares one idempotency key, so a race between them stores one id.
 */
export async function storePlatformCustomer(
  env: Env,
  accountId: string,
  platformStripeCustomerId: string,
): Promise<void> {
  await executeMoneyWrite(env, {
    accountId,
    idempotencyKey: `platform-customer:${accountId}`,
    build: (db) => buildPlatformCustomerUpdate(db, { accountId, platformStripeCustomerId }),
  });
}

/** The slice of a connected Stripe account the billing email reads. */
interface BillingEmailAccountFields {
  business_profile?: { support_email?: string | null } | null;
  email?: string | null;
}

export function resolveBillingEmailFromStripeAccount(
  stripeAccount: BillingEmailAccountFields | null,
  loginEmail: string | null,
): string | null {
  return (
    stripeAccount?.business_profile?.support_email || stripeAccount?.email || loginEmail || null
  );
}

export interface BillingEmailDeps {
  retrieveAccount: (stripeUserId: string) => Promise<BillingEmailAccountFields>;
}

/** Resolved on demand from the primary live connection, falling back to the account owner's login email. */
export async function lookupPlatformBillingEmail(
  env: Env,
  accountId: string,
  deps?: Partial<BillingEmailDeps>,
): Promise<string | null> {
  const db = getDb(env);
  const [connection] = await db
    .select({ stripeUserId: stripeConnections.stripeUserId })
    .from(stripeConnections)
    .where(
      and(eq(stripeConnections.accountId, accountId), isNull(stripeConnections.disconnectedAt)),
    )
    .orderBy(desc(stripeConnections.isPrimary), asc(stripeConnections.createdAt))
    .limit(1);
  const [owner] = await db
    .select({ email: user.email })
    .from(accountMembers)
    .innerJoin(user, eq(user.id, accountMembers.userId))
    .where(
      and(
        eq(accountMembers.accountId, accountId),
        eq(accountMembers.role, MEMBER_ROLE.OWNER),
        eq(accountMembers.status, MEMBER_STATUS.ACTIVE),
      ),
    )
    .orderBy(asc(accountMembers.createdAt))
    .limit(1);

  let stripeAccount: BillingEmailAccountFields | null = null;
  if (connection) {
    const retrieveAccount =
      deps?.retrieveAccount ?? ((id: string) => getStripe(env).accounts.retrieve(id));
    try {
      stripeAccount = await retrieveAccount(connection.stripeUserId);
    } catch (err) {
      console.error("billing email account read failed:", stripeErrorSummary(err));
    }
  }
  return resolveBillingEmailFromStripeAccount(stripeAccount, owner?.email ?? null);
}

/** Shared by every creator, so a same-day race yields one customer. */
function platformCustomerCreateIdempotencyKey(accountId: string): string {
  return `platform-customer-create:${accountId}`;
}

export interface EnsurePlatformCustomerDeps {
  lookupBillingEmail: (env: Env, accountId: string) => Promise<string | null>;
}

/** Creates on Foxhound's own Stripe account. Does not persist: the caller calls storePlatformCustomer. */
export async function ensurePlatformCustomer(
  env: Env,
  input: { existingCustomerId: string | null; accountId: string; accountName: string | null },
  deps?: Partial<EnsurePlatformCustomerDeps>,
): Promise<string> {
  if (input.existingCustomerId) return input.existingCustomerId;
  const lookupBillingEmail = deps?.lookupBillingEmail ?? lookupPlatformBillingEmail;
  const email = await lookupBillingEmail(env, input.accountId);
  const stripe = getStripe(env);
  let customer: Stripe.Customer;
  try {
    customer = await stripe.customers.create(
      {
        email: email ?? undefined,
        name: input.accountName || email || undefined,
        metadata: { account_id: input.accountId },
      },
      { idempotencyKey: platformCustomerCreateIdempotencyKey(input.accountId) },
    );
  } catch (err) {
    // Type and code only: Stripe's message can repeat the email it was sent.
    throw new Error(`platform customer create failed: ${stripeErrorSummary(err)}`);
  }
  return customer.id;
}

export async function syncPlatformCustomerEmail(
  env: Env,
  input: { customerId: string; email: string },
): Promise<void> {
  try {
    await getStripe(env).customers.update(input.customerId, { email: input.email });
  } catch (err) {
    console.error("platform customer email sync failed:", stripeErrorSummary(err));
  }
}

export interface BillingSetupSession {
  url: string;
}

/** A Stripe-hosted `setup` Checkout, so we never touch card data. */
export async function createSetupCheckoutSession(
  stripe: Stripe,
  input: {
    customerId: string;
    currency: string;
    clientReferenceId?: string;
    /** Platform billing collects the card's billing address, which Stripe Tax uses to place the merchant. */
    collectBillingAddress?: boolean;
    successUrl: string;
    cancelUrl: string;
  },
): Promise<{ url: string }> {
  const session = await stripe.checkout.sessions.create({
    mode: "setup",
    customer: input.customerId,
    client_reference_id: input.clientReferenceId,
    // Endive removed payment_method_types from Checkout: a setup session takes a currency, and
    // allowed_payment_method_types keeps it to cards.
    currency: input.currency,
    allowed_payment_method_types: ["card"],
    ...(input.collectBillingAddress ? { billing_address_collection: "required" as const } : {}),
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
  });
  if (!session.url) {
    throw new Error("stripe checkout session create returned no url");
  }
  return { url: session.url };
}

/** USD because pricing is; a saved card is charged in any invoice currency later. */
export function createBillingSetupSession(
  env: Env,
  input: { customerId: string; successUrl: string; cancelUrl: string },
): Promise<BillingSetupSession> {
  return createSetupCheckoutSession(getStripe(env), {
    ...input,
    currency: "usd",
    collectBillingAddress: true,
  });
}

export interface FinalizeSetupResult {
  ok: boolean;
  error?: string;
}

/**
 * SECURITY: the return-leg `session_id` is an unauthenticated query param. The session's customer MUST equal the
 * calling account's stored customer, or merchant A with B's session_id could update B's customer.
 */
export function assertSessionBelongsToAccount(
  session: { customer: string | { id: string } | null | undefined },
  expectedCustomerId: string | null,
): { ok: true; customerId: string } | { ok: false; error: string } {
  const customerId = asId(session.customer);
  if (!expectedCustomerId || !customerId || customerId !== expectedCustomerId) {
    return { ok: false, error: "setup session does not belong to this account" };
  }
  return { ok: true, customerId };
}

/** Customer metadata: the `created` of the setup session whose card is the default. */
const SETUP_SESSION_CREATED = "setup_session_created";

/** Injectable IO for tests. */
export interface FinalizeSetupDeps {
  retrieveSession: (sessionId: string) => Promise<Stripe.Checkout.Session>;
  setDefaultPaymentMethod: (
    customerId: string,
    paymentMethodId: string,
    sessionCreated: number,
  ) => Promise<void>;
}

/** The success_url return: makes the collected card the customer's default, for `charge_automatically` invoices. */
export async function finalizeBillingSetupSession(
  env: Env,
  input: { sessionId: string; expectedCustomerId: string | null },
  deps?: Partial<FinalizeSetupDeps>,
): Promise<FinalizeSetupResult> {
  // Lazy, so injected callers (tests) need no STRIPE_SECRET_KEY.
  let stripeClient: Stripe | null = null;
  const stripe = () => (stripeClient ??= getStripe(env));
  const retrieveSession =
    deps?.retrieveSession ??
    ((id: string) =>
      stripe().checkout.sessions.retrieve(id, { expand: ["setup_intent", "customer"] }));
  const setDefaultPaymentMethod =
    deps?.setDefaultPaymentMethod ??
    (async (customerId: string, paymentMethodId: string, sessionCreated: number) => {
      await stripe().customers.update(customerId, {
        invoice_settings: { default_payment_method: paymentMethodId },
        metadata: { [SETUP_SESSION_CREATED]: String(sessionCreated) },
      });
    });

  const session = await retrieveSession(input.sessionId);
  if (session.status !== "complete" || !session.customer) {
    return { ok: false, error: "setup session not complete" };
  }
  // Ownership gate FIRST: never mutate a customer the caller does not own.
  const owned = assertSessionBelongsToAccount(session, input.expectedCustomerId);
  if (!owned.ok) return owned;

  const paymentMethodId = setupSessionPaymentMethod(session);
  if (!paymentMethodId) {
    return { ok: false, error: "no payment method attached to setup intent" };
  }
  // The customer carries the newest session applied to it. An old return URL opened again, or one applied already,
  // changes nothing, so an older card never replaces a newer one.
  const customer = typeof session.customer === "object" ? session.customer : null;
  const applied = customer && !customer.deleted ? customer.metadata?.[SETUP_SESSION_CREATED] : null;
  if (Number(applied ?? 0) >= session.created) return { ok: true };
  await setDefaultPaymentMethod(owned.customerId, paymentMethodId, session.created);
  return { ok: true };
}

/** From the expanded setup_intent. */
export function setupSessionPaymentMethod(session: Stripe.Checkout.Session): string | null {
  const setupIntent = session.setup_intent;
  if (typeof setupIntent !== "object" || setupIntent === null) return null;
  return asId(setupIntent.payment_method);
}

export interface CardSummary {
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
}

/** Structural, so a test can inject a plain object. */
interface CustomerWithDefaultCard {
  deleted?: boolean;
  invoice_settings?: {
    default_payment_method?:
      | string
      | { card?: { brand: string; last4: string; exp_month: number; exp_year: number } | null }
      | null;
  } | null;
}

export interface DefaultCardDeps {
  retrieveCustomer: (customerId: string) => Promise<CustomerWithDefaultCard>;
}

/**
 * The card on file for /billing. Read only. Null for no card (the setup action stores the customer id before the card
 * is collected), a deleted customer, a non-card default, or a failed read.
 */
export async function getDefaultCard(
  env: Env,
  customerId: string,
  deps?: Partial<DefaultCardDeps>,
): Promise<CardSummary | null> {
  const retrieveCustomer =
    deps?.retrieveCustomer ??
    ((id: string) =>
      getStripe(env).customers.retrieve(id, {
        expand: ["invoice_settings.default_payment_method"],
      }) as Promise<CustomerWithDefaultCard>);
  try {
    const customer = await retrieveCustomer(customerId);
    if (customer.deleted) return null;
    const pm = customer.invoice_settings?.default_payment_method;
    if (!pm || typeof pm === "string" || !pm.card) return null;
    return {
      brand: pm.card.brand,
      last4: pm.card.last4,
      expMonth: pm.card.exp_month,
      expYear: pm.card.exp_year,
    };
  } catch (err) {
    console.error("billing card read failed:", errorMessage(err));
    return null;
  }
}
