// THE STRIPE APP'S BACKEND: /api/stripe-app/*, called from Foxhound's UI extension inside the Stripe Dashboard.
// The extension runs in a sandboxed iframe whose origin is null, so every answer allows any origin (Stripe's
// build-backend guide) and carries no cookie: who is asking is proved by the Stripe-Signature header alone, which
// Stripe makes for the installing account's signed-in user with the app's signing secret (fetchStripeSignature).
// The signed payload is { livemode, user_id, account_id } in that order; the extension sends the same fields in its
// body, so the payload is rebuilt from them here and never from the raw body.

import { readJson } from "@dustinedwards/site-runtime/body";
import { eq } from "drizzle-orm";
import Stripe from "stripe";

import { accounts, getDb, type Db } from "~/db";
import { DISPUTE_URGENT_HOURS } from "~/lib/dashboard/console";
import { getConsoleView } from "~/lib/dashboard/console.server";
import { getRecoveryStats } from "~/lib/dashboard/stats.server";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import { SITE_ORIGIN } from "~/lib/seo/jsonld";
import { backfillConnection } from "~/lib/webhooks/missed-events.server";
import { resolveConnection } from "~/lib/webhooks/lookups";

import { submitOwnerApproval } from "~/lib/disputes/owner-approval.server";
import { getDisputeDetail } from "~/lib/disputes/queries.server";

import { confirmLink, owningCaller, pendingClaim, type AppInstall } from "./link.server";
import { customerPanel, disputeReview, invoicePanel, paymentPanel } from "./objects.server";

const STRIPE_APP_PREFIX = "/api/stripe-app/";

/** Stripe's default tolerance for a signature's timestamp, in seconds. */
const SIGNATURE_TOLERANCE_SECONDS = 300;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Stripe-Signature, Content-Type",
  "Access-Control-Max-Age": "600",
} as const;

function reply(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { ...CORS_HEADERS, "Cache-Control": "private, no-store" },
  });
}

/** Who a verified request speaks for: a Stripe user on a Stripe account, in one mode. */
export interface StripeAppCaller {
  userId: string;
  stripeAccountId: string;
  livemode: boolean;
}

/** The signed fields of a request body, or null when any is missing or the wrong type. */
function readSignedFields(body: unknown): StripeAppCaller | null {
  if (!body || typeof body !== "object") return null;
  const { livemode, user_id, account_id } = body as Record<string, unknown>;
  if (typeof livemode !== "boolean") return null;
  if (typeof user_id !== "string" || !user_id.startsWith("usr_")) return null;
  if (typeof account_id !== "string" || !account_id.startsWith("acct_")) return null;
  return { userId: user_id, stripeAccountId: account_id, livemode };
}

/** The exact string fetchStripeSignature signed: the extension's own fields first, then user_id and account_id. */
export function signedPayload(caller: StripeAppCaller): string {
  return JSON.stringify({
    livemode: caller.livemode,
    user_id: caller.userId,
    account_id: caller.stripeAccountId,
  });
}

async function verifyStripeAppSignature(
  caller: StripeAppCaller,
  signature: string,
  secret: string,
): Promise<boolean> {
  try {
    return await Stripe.webhooks.signature!.verifyHeaderAsync(
      signedPayload(caller),
      signature,
      secret,
      SIGNATURE_TOLERANCE_SECONDS,
      Stripe.createSubtleCryptoProvider(),
    );
  } catch {
    return false;
  }
}

const installOf = (caller: StripeAppCaller): AppInstall => ({
  stripeAccountId: caller.stripeAccountId,
  livemode: caller.livemode,
});

/** Where a person starts linking: Foxhound's connect page, which signs them in and sends them to approve the app on
 *  Stripe. */
const CONNECT_URL = `${SITE_ORIGIN}/connect`;

/** POST /api/stripe-app/status: whether this Stripe account, in this mode, is linked to a Foxhound account. When it
 *  is not: where to start linking (/connect), and the email of a sign-in that has approved the app and is waiting
 *  for this app to confirm. */
async function status(env: Env, caller: StripeAppCaller): Promise<Response> {
  const resolved = await resolveConnection(env, caller.stripeAccountId, caller.livemode);
  if (!resolved) {
    const claim = await pendingClaim(env, installOf(caller));
    return reply({
      linked: false,
      livemode: caller.livemode,
      linkUrl: CONNECT_URL,
      pendingEmail: claim?.email ?? null,
    });
  }
  const [account] = await getDb(env)
    .select({ name: accounts.name })
    .from(accounts)
    .where(eq(accounts.id, resolved.accountId))
    .limit(1);
  return reply({
    linked: true,
    livemode: caller.livemode,
    accountName: account?.name ?? null,
  });
}

/** The Stripe account's display name as the Dashboard gave it to the app, from the body's account_name. Not signed:
 *  it only names the caller's own account in Foxhound, and the app's token cannot read the account to check it. */
function accountName(body: unknown): string | null {
  const name = (body as { account_name?: unknown }).account_name;
  return typeof name === "string" && name.trim() !== "" ? name.trim().slice(0, 100) : null;
}

/** How long a confirm holds its answer for the account's history to be read. */
const BACKFILL_WAIT_MS = 20_000;

/** Runs work after the answer has gone out (the request's waitUntil). */
export type Defer = (work: Promise<unknown>) => void;

/** POST /api/stripe-app/confirm: the merchant, in the Dashboard, confirms the waiting claim. Only this signed call
 *  attaches a Stripe account, so a forwarded link alone never can. Once attached, the account's last 30 days of
 *  failed payments and disputes are read, so the app's panels have them on the first look. */
async function confirm(env: Env, caller: StripeAppCaller, body: unknown, defer: Defer) {
  const result = await confirmLink(env, installOf(caller), {
    stripeUserId: caller.userId,
    accountName: accountName(body),
  });
  if (!result) return reply({ error: "no_pending_link" }, 409);
  if (!result.ok) return reply({ error: "link_refused", reason: result.plan.kind }, 409);
  // The answer waits for that read, so the panels the merchant sees next already hold their failed payments and
  // disputes rather than zeros; a long history stops holding the answer after BACKFILL_WAIT_MS and finishes behind it.
  const history = backfillConnection(env, caller.stripeAccountId, caller.livemode, new Date());
  defer(history);
  // backfillConnection never throws, so neither does the wait: the link stands whatever the read did.
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    history,
    new Promise((done) => {
      timer = setTimeout(done, BACKFILL_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
  return status(env, caller);
}

/** The linked Foxhound account for a read, or the refusal to send instead. */
async function linkedAccount(env: Env, caller: StripeAppCaller): Promise<string | Response> {
  const resolved = await resolveConnection(env, caller.stripeAccountId, caller.livemode);
  return resolved ? resolved.accountId : reply({ error: "not_linked" }, 409);
}

/** POST /api/stripe-app/summary: the linked account's headline figures for the app's home view, the same numbers
 *  the console shows (getRecoveryStats and getConsoleView), money one entry per currency. */
async function summary(env: Env, caller: StripeAppCaller): Promise<Response> {
  const accountId = await linkedAccount(env, caller);
  if (accountId instanceof Response) return accountId;
  const db = getDb(env);
  const nowMs = Date.now();
  const stats = await getRecoveryStats(db, accountId, nowMs);
  const { hero, tiles } = await getConsoleView(db, accountId, nowMs, stats.recoveryRatePct);
  return reply({
    livemode: caller.livemode,
    recoveredThisMonth: tiles.recoveredThisMonth,
    recoveryRatePct: stats.recoveryRatePct,
    atRisk: hero.atRisk,
    activeSequenceCount: hero.activeSequenceCount,
    openDisputeCount: tiles.openDisputeCount,
    disputesDueSoonCount: tiles.disputesDueSoonCount,
    disputesDueSoonHours: DISPUTE_URGENT_HOURS,
  });
}

/** The Stripe object a detail panel is open on, from the body's object_id: not signed, and needing no signature,
 *  because every read under it is scoped to the signed caller's own linked account. */
function objectId(body: unknown, prefixes: readonly string[]): string | null {
  const id = (body as { object_id?: unknown }).object_id;
  return typeof id === "string" && prefixes.some((p) => id.startsWith(p)) && id.length <= 255
    ? id
    : null;
}

/** A detail panel's route: the object id under its prefix, the caller's linked account, then the panel's read. */
const panelRoute =
  (
    prefixes: readonly string[],
    read: (db: Db, accountId: string, objectId: string) => Promise<unknown>,
  ) =>
  async (env: Env, caller: StripeAppCaller, body: unknown): Promise<Response> => {
    const id = objectId(body, prefixes);
    if (!id) return reply({ error: "bad_request" }, 400);
    const accountId = await linkedAccount(env, caller);
    if (accountId instanceof Response) return accountId;
    return reply(await read(getDb(env), accountId, id));
  };

/** Foxhound's own dispute id from the body: like an object id, unsigned and scoped to the caller's account. */
function disputeIdOf(body: unknown): string | null {
  const id = (body as { dispute_id?: unknown }).dispute_id;
  return typeof id === "string" && /^[\w-]{1,64}$/.test(id) ? id : null;
}

/** The dispute a review or approval names, the caller's linked account, and the owning sign-in the caller linked as
 *  (null when the caller is not one), or the refusal to send instead. */
async function disputeCall(env: Env, caller: StripeAppCaller, body: unknown) {
  const disputeId = disputeIdOf(body);
  if (!disputeId) return reply({ error: "bad_request" }, 400);
  const accountId = await linkedAccount(env, caller);
  if (accountId instanceof Response) return accountId;
  const owner = await owningCaller(env, accountId, {
    ...installOf(caller),
    stripeUserId: caller.userId,
  });
  return { disputeId, accountId, owner };
}

/** POST /api/stripe-app/dispute: one dispute's saved evidence, and whether this caller may approve it. */
async function dispute(env: Env, caller: StripeAppCaller, body: unknown): Promise<Response> {
  const call = await disputeCall(env, caller, body);
  if (call instanceof Response) return call;
  const review = await disputeReview(
    getDb(env),
    call.accountId,
    call.disputeId,
    call.owner !== null,
  );
  return review ? reply(review) : reply({ error: "not_found" }, 404);
}

/** POST /api/stripe-app/approve: the owner approves the dispute's saved evidence and Foxhound submits it to Stripe,
 *  by the same path and rules as the dispute page's Approve and submit. Only a Stripe user who linked the app as the
 *  account's owner can; anyone else is refused before the dispute is read. */
async function approve(env: Env, caller: StripeAppCaller, body: unknown): Promise<Response> {
  const call = await disputeCall(env, caller, body);
  if (call instanceof Response) return call;
  if (!call.owner) return reply({ error: "not_owner" }, 403);
  const db = getDb(env);
  const detail = await getDisputeDetail(db, call.accountId, call.disputeId);
  if (!detail) return reply({ error: "not_found" }, 404);
  const result = await submitOwnerApproval(db, env, call.accountId, detail, call.owner);
  if (!result.ok) return reply({ error: "approve_failed", reason: result.error }, result.status);
  return reply(await disputeReview(db, call.accountId, call.disputeId, true));
}

const ROUTES: Record<
  string,
  (env: Env, caller: StripeAppCaller, body: unknown, defer: Defer) => Promise<Response>
> = {
  status,
  confirm,
  summary,
  // POST /api/stripe-app/invoice: the invoice's recovery, or null when Foxhound never saw it fail.
  invoice: panelRoute(["in_"], async (db, accountId, id) => ({
    recovery: await invoicePanel(db, accountId, id),
  })),
  // POST /api/stripe-app/customer: the customer's recoveries and disputes, newest first.
  customer: panelRoute(["cus_"], customerPanel),
  // POST /api/stripe-app/payment: the disputes on this payment. The page is a payment intent's, or a bare charge's
  // when the payment was made with the Charges API.
  payment: panelRoute(["pi_", "ch_", "py_"], paymentPanel),
  dispute,
  approve,
};

/** The gateway step's answer for any path under /api/stripe-app/. */
export async function stripeAppReply(
  request: Request,
  env: Env,
  pathname: string,
  defer: Defer,
): Promise<Response> {
  if (request.method === "OPTIONS")
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  const handler = ROUTES[pathname.slice(STRIPE_APP_PREFIX.length)];
  if (!handler) return reply({ error: "not_found" }, 404);
  if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  // Fail closed until the app's signing secret is set: nothing here answers an unsigned caller.
  const secret = env.STRIPE_APP_SECRET;
  if (!secret) return reply({ error: "not_configured" }, 503);

  let body: unknown;
  try {
    body = await readJson(request, BODY_MAX_BYTES);
  } catch (err) {
    if (err instanceof Response) return reply({ error: "bad_request" }, err.status);
    return reply({ error: "bad_request" }, 400);
  }
  const caller = readSignedFields(body);
  if (!caller) return reply({ error: "bad_request" }, 400);
  const signature = request.headers.get("stripe-signature") ?? "";
  if (!(await verifyStripeAppSignature(caller, signature, secret))) {
    return reply({ error: "invalid_signature" }, 401);
  }
  return handler(env, caller, body, defer);
}
