import { Alert } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { TextField } from "capsomer/react/field";
import { PermissionList } from "capsomer/react/consent";
import { data, Form, redirect, useNavigation } from "react-router";
import { AuthLink } from "~/components/auth-link";
import { ConnectFrame, ConnectHeading } from "~/components/connect-frame";
import { ADD_ACCOUNT_PATH } from "~/lib/nav/paths";

import "capsomer/banner.css";
import "capsomer/button.css";
import "capsomer/consent.css";
import "capsomer/field.css";
import "capsomer/panel.css";
// Capsomer's tokens and the amber family (capbase layer), which the panel, the button, the field, the banner and alert, and the focus ring read. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

import { getDb, stripeConnections } from "~/db";
import { HELD_INSTALL_PATH, loginRedirectPath } from "~/lib/auth/next-path";
import {
  createAccountForUser,
  createAdditionalAccount,
  getSession,
  MEMBER_ROLE,
  resolveActiveMembership,
  resolveMembership,
  setSessionActiveAccount,
} from "~/lib/auth";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import {
  buildAppInstallUrl,
  installedAppUrl,
  installPlaces,
  isInstallPlace,
  isTestPlace,
  type InstallPlace,
} from "~/lib/stripe-app/install";
import { hasHeldInstall } from "~/lib/stripe-app/held-install.server";
import { buildConnectState, CONNECT_ACTION } from "~/lib/stripe/connect-state";
import { activeConnectionWhere, isTestAccount } from "~/lib/stripe/connections.server";
import { setOAuthStateCookie } from "~/lib/stripe/state-cookie";

import type { Route } from "./+types/connect";
import { readForm } from "@dustinedwards/site-runtime/body";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import "~/auth.css";

// Hydrates: this page has client logic (root.tsx renders <Scripts/> only for a route that says so).
export const handle = { hydrate: true };

export function meta() {
  return [{ title: "Set up your account - Foxhound" }];
}

/** The signed-in person and the database; a signed-out visitor is sent to sign in and back here. */
async function signedIn({ request, context }: Route.LoaderArgs | Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  const session = await getSession(env, request);
  if (!session) throw redirect(loginRedirectPath(new URL(request.url)));
  return { env, session, db: getDb(env) };
}

const NAME_REQUIRED = data({ error: "Enter a name for your account." }, { status: 400 });

// Account setup, then Connect Stripe. A signed-in user with no account lands here; once the account exists, this sends an owner to install the Stripe App (the code comes back to /stripe-app/installed).
export async function loader(args: Route.LoaderArgs) {
  const { request } = args;
  const { env, session, db } = await signedIn(args);
  // THE ACTIVE ACCOUNT, not the earliest: the install the action starts attaches to the active one, so the name and connection state shown must be its.
  const membership = await resolveActiveMembership(
    db,
    session.user.id,
    session.session.activeAccountId ?? null,
  );

  let hasConnection = false;
  if (membership) {
    const rows = await db
      .select({ id: stripeConnections.id })
      .from(stripeConnections)
      .where(activeConnectionWhere(membership.accountId))
      .limit(1);
    hasConnection = rows.length > 0;
  }

  const params = new URL(request.url).searchParams;
  return {
    hasAccount: Boolean(membership),
    // "+ Add account": name another account before connecting it.
    adding: Boolean(membership) && params.get("add") === "1",
    accountName: membership?.accountName ?? null,
    userName: session.user.name,
    hasConnection,
    // Only an owner may attach a Stripe account; a member is told so instead of being offered a button the action and the callback would refuse.
    isOwner: membership?.role === MEMBER_ROLE.OWNER,
    // A test account takes no live Stripe connection, so the page offers only the test places there.
    testAccount: membership ? await isTestAccount(db, membership.accountId) : false,
    // Where the app can be installed from here: live mode, and Stripe's two test places when their links are set.
    places: installPlaces(env),
    // The place the visitor came to connect (the Stripe app's own link says so), offered first.
    hint: isInstallPlace(params.get("place")) ? (params.get("place") as InstallPlace) : null,
    // Approved on Stripe and waiting for the merchant to confirm in the app (app/routes/stripe-app/installed.ts).
    installed: params.get("installed") === "1",
    appUrl: installedAppUrl(params.get("stripe"), params.get("test") === "1"),
    error: params.get("error"),
  };
}

export async function action(args: Route.ActionArgs) {
  const { request } = args;
  const { env, session, db } = await signedIn(args);
  const form = await readForm(request, BODY_MAX_BYTES);
  const chosen = form.get("place");
  // Only "does this user hold ANY account" is read here, the same under every resolution; the active account is resolved below where it matters.
  const membership = await resolveMembership(db, session.user.id);

  // "+ Add account": another account, made active for this sign-in, then connected from this page.
  if (membership && form.get("intent") === "add-account") {
    const name = String(form.get("name") ?? "").trim();
    if (!name) return NAME_REQUIRED;
    const accountId = await createAdditionalAccount(env, session.user.id, name);
    await setSessionActiveAccount(db, session.session.id, accountId);
    return redirect("/connect");
  }

  // No account yet, and not a test install (which gets an account of its own): create it. A double-submit can pass the read above twice; createAccountForUser serializes both under one idempotency key, so the second is a no-op, and both redirect to /connect.
  if (!membership && !isTestPlace(chosen)) {
    const name = String(form.get("name") ?? "").trim();
    if (!name) return NAME_REQUIRED;
    await createAccountForUser(env, db, session.user.id, name);
    // A live install approved before there was an account waits for this one (/stripe-app/installed).
    return redirect(hasHeldInstall(request) ? HELD_INSTALL_PATH : "/connect");
  }

  // Send the person to approve Foxhound's Stripe App where they chose (live mode unless the button said test mode or
  // sandbox), with a CSRF state cookie.
  const place = isInstallPlace(chosen) ? chosen : "live";
  const state = buildConnectState(CONNECT_ACTION, session.user.id);
  const installUrl = buildAppInstallUrl(env, state, place);
  if (!installUrl) {
    return data(
      { error: "The Stripe App is not configured in this environment yet." },
      { status: 400 },
    );
  }
  // A live install joins the active account, so ONLY ITS OWNER STARTS ONE. The callback asks again after the exchange, so this is the early, clear refusal rather than the only one. A test install makes or rejoins a test account of the person's own.
  if (place === "live") {
    const active = await resolveActiveMembership(
      db,
      session.user.id,
      session.session.activeAccountId ?? null,
    );
    if (active?.role !== MEMBER_ROLE.OWNER) {
      return data({ error: OWNER_REQUIRED_MESSAGE }, { status: 403 });
    }
    // The callback refuses a live install on a test account; refusing here saves the trip to Stripe.
    if (await isTestAccount(db, active.accountId)) {
      return data({ error: TEST_ACCOUNT_MESSAGE }, { status: 409 });
    }
  }
  // MARKED "connect": the callback refuses a state that says anything else.
  return redirect(installUrl, {
    headers: { "Set-Cookie": setOAuthStateCookie(state) },
  });
}

// The access-disclosure panel, on the screen where a merchant grants the connection. The lines are fixed as copy, never by narrowing the scope:
// - The read line is the wider one: Foxhound reads every customer, subscription, invoice and charge (intelligence/sync.server.ts), failed one-time payments, disputes and payment methods.
// - No "Register a webhook to receive payment events": Foxhound never calls webhookEndpoints.create on a connected account; Connect events reach one platform-level endpoint.
// - The "can do" list names every write the grant is used for: retrying an invoice, setting a customer's default payment method (card-update/service.ts), opening a subscription-mode Stripe checkout for a win-back customer who chooses to resubscribe (createResubscribeSession), submitting dispute evidence a person approved (disputes/submission.ts), closing a dispute the merchant chose to accept (disputes/accept.server.ts), and refunding a charge the merchant chose to refund after an early fraud warning (disputes/fraud-warnings.server.ts).
// - "Create new charges or move money" is false: a retried invoice moves money, and a completed win-back checkout makes a new subscription, invoice and charge. Foxhound charges a customer only those two ways; a failed one-time payment is finished by the customer on a payment page (card-update/one-time.server.ts), with no write from Foxhound.
const CONNECTION_CAN = [
  "Read your invoices, payments, subscriptions, disputes, and customer records",
  "Retry failed invoice payments",
  "Set a customer default payment method after that customer updates their card",
  "Open a Stripe checkout when a former customer chooses to resubscribe",
  "Submit dispute evidence, only after someone on your team approves it",
  "Close a dispute at Stripe, only when you choose to accept it",
  "Refund a charge, only when you choose to refund it after an early fraud warning",
];

const CONNECTION_CANNOT = [
  "Charge a customer except by retrying a failed invoice or through a payment page they complete",
  "Access your payouts or bank account",
  "Store raw card data",
];

/** The inner box: the two lists on the page ground, inside the card, as Capsomer's permission lists. */
function AccessDisclosure() {
  return (
    <div className="fh-connect-note">
      <PermissionList
        id="connect-can"
        heading="What Foxhound can do"
        items={CONNECTION_CAN}
        allowed
      />
      <PermissionList
        id="connect-cannot"
        heading="What Foxhound can never do"
        items={CONNECTION_CANNOT}
        allowed={false}
      />
    </div>
  );
}

// Foxhound's own refusal: only an account owner attaches a Stripe account.
// Shown by the action, the callback's bounce and the page itself.
const OWNER_REQUIRED_MESSAGE =
  "Only an account owner can connect live Stripe to this account. Ask the owner to connect it.";

// Foxhound's own refusal: a test account bills nothing, so live Stripe never connects to it.
const TEST_ACCOUNT_MESSAGE =
  "This is your test account. It only works with Stripe test data. To connect live Stripe, switch to your live Foxhound account and connect again.";

// Error words for every code Foxhound's callback sends here. stripe_account_already_connected is Foxhound's own refusal (one live Foxhound account per Stripe account); "Please try again" would be untrue there, since trying again is refused again, and the sentence names no account, so it tells nobody whose ledger holds it.
const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  denied: "You canceled the Stripe connection. Try again when ready.",
  invalid_state:
    "That approval was started in another browser or by another sign-in, so Foxhound didn't use it. Choose where you installed Foxhound below and approve it on Stripe again.",
  install_expired:
    "The Stripe install you approved waited more than 30 minutes for a sign-in. Choose where you installed Foxhound below and approve it on Stripe again.",
  no_code: "Stripe did not return an authorization code. Please try again.",
  no_account: "Name your Foxhound account first, then connect Stripe.",
  token_exchange_failed: "Stripe could not complete the connection. Please try again.",
  stripe_account_already_connected:
    "This Stripe account is already connected to a Foxhound account.",
  already_connected:
    "This Stripe account is already connected to your Foxhound account. Nothing was changed.",
  owner_required: OWNER_REQUIRED_MESSAGE,
  test_account: TEST_ACCOUNT_MESSAGE,
  scope_refused: "Stripe did not grant the read and write access Foxhound needs. Please try again.",
};
const OAUTH_ERROR_FALLBACK = "Something went wrong. Please try again.";

const PLACE_LABELS: Record<InstallPlace, string> = {
  live: "Connect Stripe",
  test: "Connect Stripe test mode",
  sandbox: "Connect a Stripe sandbox",
};

/** One button per place, in one form; the first is the primary one. */
function PlaceButtons({ places, busy }: { places: InstallPlace[]; busy: boolean }) {
  return (
    <Form method="post" className="fh-connect-try">
      {places.map((place, i) => (
        <Button
          key={place}
          type="submit"
          variant={i === 0 ? "primary" : "secondary"}
          pending={busy && i === 0}
          block
          name="place"
          value={place}
        >
          {PLACE_LABELS[place]}
        </Button>
      ))}
    </Form>
  );
}

/** The places in the order to offer them: the one the visitor came for first, then live, test mode, sandbox. */
function ordered(places: InstallPlace[], hint: InstallPlace | null): InstallPlace[] {
  return hint && places.includes(hint) ? [hint, ...places.filter((p) => p !== hint)] : places;
}

const WHICH_PLACE =
  "Choose where you installed Foxhound in Stripe. Installed it in test mode or a sandbox? Choose that one, not Connect Stripe: Foxhound links it to a test account of its own that sends no emails and bills nothing.";

export default function Connect({ loaderData, actionData }: Route.ComponentProps) {
  const busy = useNavigation().state !== "idle";
  const oauthError = loaderData.error
    ? (OAUTH_ERROR_MESSAGES[loaderData.error] ?? OAUTH_ERROR_FALLBACK)
    : null;
  const testPlaces = loaderData.places.filter(isTestPlace);

  // Approved on Stripe: the last step is in the app, where the merchant sees whose sign-in asked.
  if (loaderData.installed) {
    return (
      <ConnectFrame>
        <ConnectHeading
          title="One more step in Stripe"
          subtitle="Open Foxhound in your Stripe Dashboard and press Confirm. Foxhound opens a page here for you to approve, then links your account."
        />
        <p className="fh-small fh-quiet fh-center">
          The request waits 30 minutes, for this sign-in. If it runs out, or you sign out, connect
          again from this page.
        </p>
        <p className="fh-auth-after fh-small">
          <a href={loaderData.appUrl}>Open Foxhound in Stripe</a>
        </p>
      </ConnectFrame>
    );
  }

  // No account yet, or another one: name it. The account exists before a live connection does; a test install makes
  // its own.
  if (!loaderData.hasAccount || loaderData.adding) {
    return (
      <ConnectFrame>
        <ConnectHeading
          title={loaderData.adding ? "Add an account" : "Name your account"}
          subtitle={
            loaderData.adding
              ? "A new Foxhound account, for another live Stripe account. You connect it next."
              : undefined
          }
        />
        <Form method="post" className="fh-connect-form">
          {actionData?.error ? <Alert tone="crit">{actionData.error}</Alert> : null}
          {loaderData.adding ? <input type="hidden" name="intent" value="add-account" /> : null}
          {/* The browser's required check, with no "Required" marker: this
              step has one field and never had one. */}
          <TextField
            id="connect-account-name"
            label="Account name"
            name="name"
            autoComplete="organization"
            required
            showRequired={false}
            defaultValue={loaderData.adding ? undefined : (loaderData.userName ?? undefined)}
          />
          <Button type="submit" variant="primary" pending={busy}>
            {busy ? "Creating..." : "Create account"}
          </Button>
        </Form>
        {testPlaces.length > 0 ? (
          <>
            <p className="fh-connect-try fh-small fh-quiet">
              Installed Foxhound in Stripe test mode or a sandbox? Connect it now. Foxhound makes a
              test account for it, with no name needed.
            </p>
            <PlaceButtons places={ordered(testPlaces, loaderData.hint)} busy={busy} />
          </>
        ) : null}
        {oauthError ? (
          <div className="fh-mt-4">
            <Alert tone="crit">{oauthError}</Alert>
          </div>
        ) : null}
      </ConnectFrame>
    );
  }

  const refusal = oauthError ?? actionData?.error;
  const refusalAlert = refusal ? (
    <div className="fh-mb-6">
      <Alert tone="crit">{refusal}</Alert>
    </div>
  ) : null;

  // Stripe is connected to this account. Never a dead end: test mode and a sandbox can still be connected from here,
  // each to a test account of its own, and another live Stripe account goes on a new Foxhound account.
  if (loaderData.hasConnection) {
    return (
      <ConnectFrame>
        <ConnectHeading title="Stripe connected" subtitle={loaderData.accountName ?? undefined} />
        {refusalAlert}
        <p className="fh-auth-after fh-small">
          <AuthLink to="/console">Go to dashboard</AuthLink>
        </p>
        {testPlaces.length > 0 ? (
          <>
            <p className="fh-connect-try fh-small fh-quiet">
              Installed Foxhound in Stripe test mode or a sandbox too? Connect it here. Each one
              gets a test account of its own that sends no emails and bills nothing.
            </p>
            <PlaceButtons places={ordered(testPlaces, loaderData.hint)} busy={busy} />
          </>
        ) : null}
        {loaderData.isOwner && !loaderData.testAccount ? (
          <p className="fh-connect-fine fh-tiny fh-quiet">
            Another live Stripe account? <AuthLink to={ADD_ACCOUNT_PATH}>Add an account</AuthLink>
          </p>
        ) : null}
      </ConnectFrame>
    );
  }

  // Account exists, Stripe not yet connected. Live mode joins this account, so only its owner is offered it.
  const offered = loaderData.places.filter(
    (place) => place !== "live" || (loaderData.isOwner && !loaderData.testAccount),
  );
  return (
    <ConnectFrame>
      <ConnectHeading
        title="Connect your Stripe account"
        subtitle="Foxhound needs read/write access to retry failed invoices on your behalf. You can disconnect at any time."
      />
      {refusalAlert}
      <AccessDisclosure />
      {loaderData.places.length === 0 ? (
        <p className="fh-center fh-small fh-quiet">
          The Stripe App is not configured in this environment yet.
        </p>
      ) : (
        <>
          {!loaderData.isOwner ? (
            <p className="fh-center fh-small fh-quiet">{OWNER_REQUIRED_MESSAGE}</p>
          ) : loaderData.testAccount && refusal !== TEST_ACCOUNT_MESSAGE ? (
            <p className="fh-center fh-small fh-quiet">{TEST_ACCOUNT_MESSAGE}</p>
          ) : null}
          {offered.length > 1 ? (
            <p className="fh-connect-try fh-small fh-quiet">{WHICH_PLACE}</p>
          ) : null}
          {offered.length > 0 ? (
            <PlaceButtons places={ordered(offered, loaderData.hint)} busy={busy} />
          ) : null}
        </>
      )}
      <p className="fh-auth-after fh-tiny fh-quiet">
        Not ready? <AuthLink to="/demos/recovery">See a demo first</AuthLink>
      </p>
      <p className="fh-connect-fine fh-tiny fh-quiet">
        <AuthLink to="/settings">Manage account</AuthLink>
      </p>
    </ConnectFrame>
  );
}
