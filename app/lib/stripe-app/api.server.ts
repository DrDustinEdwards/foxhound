// THE STRIPE APP'S BACKEND: /api/stripe-app/*, called from Foxhound's UI extension inside the Stripe Dashboard.
// The extension runs in a sandboxed iframe whose origin is null, so every answer allows any origin (Stripe's
// build-backend guide) and carries no cookie: who is asking is proved by the Stripe-Signature header alone, which
// Stripe makes for the installing account's signed-in user with the app's signing secret (fetchStripeSignature).
// The signed payload is { livemode, route, object, user_id, account_id } in that order: route is the call's name
// (status, approve, ...) and object the Stripe object or dispute it is about, or "" for a call about none. So a
// signature made for one call cannot be sent with another, and one made for a read cannot approve. The payload is
// rebuilt here from the path and the body's fields, never from the raw body.

import { readJson } from "@dustinedwards/site-runtime/body";
import { withTimeout } from "@dustinedwards/site-runtime/time";
import { eq } from "drizzle-orm";
import Stripe from "stripe";

import { accounts, getDb, type Db } from "~/db";
import { DISPUTE_URGENT_HOURS } from "~/lib/dashboard/console";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import { SITE_ORIGIN } from "~/lib/seo/jsonld";
import { backfillConnection } from "~/lib/webhooks/missed-events.server";
import { resolveConnection } from "~/lib/webhooks/lookups";

import { submitOwnerApproval } from "~/lib/disputes/owner-approval.server";

import {
  type ClaimProof,
  confirmLink,
  owningCaller,
  pendingClaim,
  type AppInstall,
} from "./link.server";
import {
  customerPanel,
  disputeReview,
  invoicePanel,
  panelScope,
  paymentPanel,
  scopedDisputeDetail,
  summaryFigures,
  type PanelScope,
} from "./objects.server";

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
interface StripeAppCaller {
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

/** What a call is about, from its body: the Stripe object a panel is open on, or Foxhound's dispute id. */
function objectOf(body: unknown): string {
  const { object_id, dispute_id } = body as Record<string, unknown>;
  const id = object_id ?? dispute_id ?? "";
  return typeof id === "string" ? id : "";
}

/** The exact string fetchStripeSignature signed: the extension's own fields first, then user_id and account_id. */
export function signedPayload(caller: StripeAppCaller, route: string, object = ""): string {
  return JSON.stringify({
    livemode: caller.livemode,
    route,
    object,
    user_id: caller.userId,
    account_id: caller.stripeAccountId,
  });
}

async function verifyStripeAppSignature(
  payload: string,
  signature: string,
  secret: string,
): Promise<boolean> {
  try {
    return await Stripe.webhooks.signature!.verifyHeaderAsync(
      payload,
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
    accountId: resolved.accountId,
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
type Defer = (work: Promise<unknown>) => void;

/** The code /stripe-app/authorize gave and the app's PKCE verifier, from the body's code and verifier. Not signed:
 *  together they are themselves the secret. */
function claimProof(body: unknown): ClaimProof {
  const { code, verifier } = body as { code?: unknown; verifier?: unknown };
  const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : "");
  return { code: text(code), verifier: text(verifier) };
}

/** POST /api/stripe-app/confirm: the merchant, in the Dashboard, confirms the waiting claim with the code they got by
 *  approving at /stripe-app/authorize. Only this signed call attaches a Stripe account, so a forwarded link alone
 *  never can. Once attached, the account's last 30 days of
 *  failed payments and disputes are read, so the app's panels have them on the first look. */
async function confirm(env: Env, caller: StripeAppCaller, body: unknown, defer: Defer) {
  const result = await confirmLink(env, installOf(caller), {
    stripeUserId: caller.userId,
    accountName: accountName(body),
    proof: claimProof(body),
  });
  if (!result) return reply({ error: "no_pending_link" }, 409);
  if ("wrongCode" in result) {
    return reply(result.left > 0 ? { error: "wrong_code" } : { error: "code_locked" }, 409);
  }
  if (!result.ok) return reply({ error: "link_refused", reason: result.plan.kind }, 409);
  // The answer waits for that read, so the panels the merchant sees next already hold their failed payments and
  // disputes rather than zeros; a long history stops holding the answer after BACKFILL_WAIT_MS and finishes behind it.
  const history = backfillConnection(env, caller.stripeAccountId, caller.livemode, new Date());
  defer(history);
  // The wait gives up at its time limit and the answer goes out: the link stands whatever the read did.
  await withTimeout(history, BACKFILL_WAIT_MS).catch(() => {});
  return status(env, caller);
}

/** The caller's own connection for a read, or the refusal to send instead. */
async function linkedScope(env: Env, caller: StripeAppCaller): Promise<PanelScope | Response> {
  const resolved = await resolveConnection(env, caller.stripeAccountId, caller.livemode);
  return resolved ? panelScope(getDb(env), resolved) : reply({ error: "not_linked" }, 409);
}

/** POST /api/stripe-app/summary: the headline figures of the caller's connection for the app's home view, by the
 *  console's rules (summaryFigures), money one entry per currency. */
async function summary(env: Env, caller: StripeAppCaller): Promise<Response> {
  const scope = await linkedScope(env, caller);
  if (scope instanceof Response) return scope;
  return reply({
    livemode: caller.livemode,
    ...(await summaryFigures(getDb(env), scope, Date.now())),
    disputesDueSoonHours: DISPUTE_URGENT_HOURS,
  });
}

/** The Stripe object a detail panel is open on, from the body's object_id. Every read under it is scoped to the
 *  signed caller's own connection. */
function objectId(body: unknown, prefixes: readonly string[]): string | null {
  const id = (body as { object_id?: unknown }).object_id;
  return typeof id === "string" && prefixes.some((p) => id.startsWith(p)) && id.length <= 255
    ? id
    : null;
}

/** A detail panel's route: the object id under its prefix, the caller's connection, then the panel's read. */
const panelRoute =
  (
    prefixes: readonly string[],
    read: (db: Db, scope: PanelScope, objectId: string) => Promise<unknown>,
  ) =>
  async (env: Env, caller: StripeAppCaller, body: unknown): Promise<Response> => {
    const id = objectId(body, prefixes);
    if (!id) return reply({ error: "bad_request" }, 400);
    const scope = await linkedScope(env, caller);
    if (scope instanceof Response) return scope;
    return reply(await read(getDb(env), scope, id));
  };

/** Foxhound's own dispute id from the body: like an object id, scoped to the caller's connection. */
function disputeIdOf(body: unknown): string | null {
  const id = (body as { dispute_id?: unknown }).dispute_id;
  return typeof id === "string" && /^[\w-]{1,64}$/.test(id) ? id : null;
}

/** The dispute a review or approval names, the caller's connection, and the owning sign-in the caller linked as
 *  (null when the caller is not one), or the refusal to send instead. */
async function disputeCall(env: Env, caller: StripeAppCaller, body: unknown) {
  const disputeId = disputeIdOf(body);
  if (!disputeId) return reply({ error: "bad_request" }, 400);
  const scope = await linkedScope(env, caller);
  if (scope instanceof Response) return scope;
  const owner = await owningCaller(env, scope.accountId, {
    ...installOf(caller),
    stripeUserId: caller.userId,
  });
  return { disputeId, scope, owner };
}

/** POST /api/stripe-app/dispute: one dispute's saved evidence, and whether this caller may approve it. */
async function dispute(env: Env, caller: StripeAppCaller, body: unknown): Promise<Response> {
  const call = await disputeCall(env, caller, body);
  if (call instanceof Response) return call;
  const review = await disputeReview(getDb(env), call.scope, call.disputeId, call.owner !== null);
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
  const detail = await scopedDisputeDetail(db, call.scope, call.disputeId);
  if (!detail) return reply({ error: "not_found" }, 404);
  const result = await submitOwnerApproval(db, env, call.scope.accountId, detail, call.owner);
  if (!result.ok) return reply({ error: "approve_failed", reason: result.error }, result.status);
  return reply(await disputeReview(db, call.scope, call.disputeId, true));
}

const ROUTES: Record<
  string,
  (env: Env, caller: StripeAppCaller, body: unknown, defer: Defer) => Promise<Response>
> = {
  status,
  confirm,
  summary,
  // POST /api/stripe-app/invoice: the invoice's recovery, or null when Foxhound never saw it fail.
  invoice: panelRoute(["in_"], async (db, scope, id) => ({
    recovery: await invoicePanel(db, scope, id),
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
  const route = pathname.slice(STRIPE_APP_PREFIX.length);
  const handler = ROUTES[route];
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
  const payload = signedPayload(caller, route, objectOf(body));
  if (!(await verifyStripeAppSignature(payload, signature, secret))) {
    return reply({ error: "invalid_signature" }, 401);
  }
  return handler(env, caller, body, defer);
}
