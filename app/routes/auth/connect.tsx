import { Alert } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { ButtonLink } from "capsomer/react/link";
import { TextField } from "capsomer/react/field";
import { PermissionList } from "capsomer/react/consent";
import type { ReactNode } from "react";
import { data, Form, redirect, useNavigation } from "react-router";
import { AuthHeading, AuthLink } from "~/components/auth-link";
import { ConnectFrame } from "~/components/connect-frame";
import { ADD_ACCOUNT_PATH } from "~/lib/nav/paths";
import { SUPPORT_EMAIL } from "~/lib/constants";

import "capsomer/banner.css";
import "capsomer/button.css";
import "capsomer/consent.css";
import "capsomer/field.css";
import "capsomer/panel.css";
// Capsomer's tokens and the amber family (capbase layer), which every component here reads. The site header loads the
// same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

import { getDb } from "~/db";
import { HELD_INSTALL_PATH, loginRedirectPath } from "~/lib/auth/next-path";
import {
  createAccountForUser,
  createAdditionalAccount,
  getSession,
  isOwner,
  resolveActiveMembership,
  resolveMembership,
  setSessionActiveAccount,
} from "~/lib/auth";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import {
  buildAppInstallUrl,
  installPlaces,
  isInstallPlace,
  isTestPlace,
  type InstallPlace,
} from "~/lib/stripe-app/install";
import { hasHeldInstall } from "~/lib/stripe-app/held-install.server";
import { buildConnectState, CONNECT_ACTION } from "~/lib/stripe/connect-state";
import { findActiveConnection, isTestAccount } from "~/lib/stripe/connections.server";
import { setOAuthStateCookie } from "~/lib/stripe/state-cookie";
import { readForm } from "@dustinedwards/site-runtime/body";
import { BODY_MAX_BYTES } from "~/lib/http/body";

import type { Route } from "./+types/connect";
import "~/auth.css";

// Hydrates: this page has client logic (root.tsx renders <Scripts/> only for a route that says so).
export const handle = { hydrate: true };

export function meta() {
  return [{ title: "Connect Stripe - Foxhound" }];
}

/** The signed-in person and the database; a signed-out visitor is sent to sign in and back here. */
async function signedIn({ request, context }: Route.LoaderArgs | Route.ActionArgs) {
  const { env } = context.get(cloudflareContext);
  const session = await getSession(env, request);
  if (!session) throw redirect(loginRedirectPath(new URL(request.url)));
  return { env, session, db: getDb(env) };
}

const NAME_REQUIRED = data({ error: "Enter your business name." }, { status: 400 });

// The business name and Connect Stripe, on one page: an owner is sent to install the Stripe App, and the code comes back
// to /stripe-app/installed, which attaches the account and goes on to /setup.
export async function loader(args: Route.LoaderArgs) {
  const { request } = args;
  const { env, session, db } = await signedIn(args);
  // THE ACTIVE ACCOUNT, not the earliest: the install the action starts attaches to the active one, so the name and connection state shown must be its.
  const membership = await resolveActiveMembership(
    db,
    session.user.id,
    session.session.activeAccountId ?? null,
  );

  const params = new URL(request.url).searchParams;
  const place = params.get("place");
  return {
    hasAccount: Boolean(membership),
    // "+ Add a business": name another account before connecting it.
    adding: Boolean(membership) && params.get("add") === "1",
    accountName: membership?.accountName ?? null,
    email: session.user.email,
    hasConnection: membership
      ? (await findActiveConnection(db, membership.accountId)) !== null
      : false,
    // Only an owner may attach a live Stripe account; a member is told so rather than offered a button that is refused.
    isOwner: isOwner(membership),
    // A test account takes no live Stripe connection, so the page offers only the test places there.
    testAccount: membership ? await isTestAccount(db, membership.accountId) : false,
    // Where the app can be installed from here: live mode, and Stripe's two test places when their links are set.
    places: installPlaces(env),
    // The place the visitor came to connect (the Stripe app's own link says so), offered first.
    hint: isInstallPlace(place) ? place : null,
    error: params.get("error"),
  };
}

export async function action(args: Route.ActionArgs) {
  const { request } = args;
  const { env, session, db } = await signedIn(args);
  const form = await readForm(request, BODY_MAX_BYTES);
  const chosen = form.get("place");
  const place = isInstallPlace(chosen) ? chosen : "live";
  let activeAccountId = session.session.activeAccountId ?? null;

  // A live install joins an account, so the first one, or "+ Add a business"'s, is made here from the business name. A
  // test install gets an account of its own. A double-submit's second create of a first account is a no-op under
  // createAccountForUser's idempotency key.
  if (place === "live") {
    const first = (await resolveMembership(db, session.user.id)) === null;
    if (first || form.get("intent") === "add-account") {
      const name = String(form.get("name") ?? "").trim();
      if (!name) return NAME_REQUIRED;
      if (first) {
        await createAccountForUser(env, db, session.user.id, name);
        // A live install approved before there was an account waits for this one (/stripe-app/installed).
        if (hasHeldInstall(request)) return redirect(HELD_INSTALL_PATH);
      } else {
        activeAccountId = await createAdditionalAccount(env, session.user.id, name);
        await setSessionActiveAccount(db, session.session.id, activeAccountId);
      }
    }
  }

  const active = await resolveActiveMembership(db, session.user.id, activeAccountId);
  // A live install joins the active account, so ONLY ITS OWNER STARTS ONE, and never on a test account.
  // /stripe-app/installed asks again; this is the early, clear refusal.
  if (place === "live") {
    if (!isOwner(active)) return data({ error: OWNER_REQUIRED_MESSAGE }, { status: 403 });
    if (await isTestAccount(db, active.accountId)) {
      return data({ error: TEST_ACCOUNT_MESSAGE }, { status: 409 });
    }
  }
  // MARKED "connect", with the person and the account: /stripe-app/installed attaches for no other state.
  const state = buildConnectState(CONNECT_ACTION, session.user.id, {
    accountId: active?.accountId,
    fromStripe: isInstallPlace(new URL(request.url).searchParams.get("place")),
  });
  const installUrl = buildAppInstallUrl(env, state, place);
  if (!installUrl) {
    return data(
      { error: "The Stripe App is not configured in this environment yet." },
      { status: 400 },
    );
  }
  return redirect(installUrl, {
    headers: { "Set-Cookie": setOAuthStateCookie(state) },
  });
}

// The access disclosure on the screen where a merchant grants the connection. The lines are fixed as copy, never by
// narrowing the scope. The "can do" list names every write the grant is used for: card-update/service.ts,
// createResubscribeSession, disputes/submission.ts and cron/dispute-auto-submit.ts, card-update/one-time.server.ts,
// disputes/accept.server.ts and disputes/fraud-warnings.server.ts. No webhook line: Foxhound never registers one on a
// connected account. "Move money" is not denied: a retried invoice and a win-back checkout both charge a customer.
const CONNECTION_CAN = [
  "Read your invoices, payments, subscriptions, disputes, and customer records",
  "Retry failed invoice payments",
  "Set a customer default payment method after that customer updates their card",
  "Open a Stripe checkout when a former customer chooses to resubscribe",
  "Submit dispute evidence after someone on your team approves it, or before the deadline if you turn on auto-submit (off by default)",
  "Complete a failed one-time payment when the customer pays it on Foxhound's payment page",
  "Close a dispute at Stripe, only when you choose to accept it",
  "Refund a charge after an early fraud warning, only if you choose",
];

const CONNECTION_CANNOT = [
  "Start a new charge on its own. It only retries a payment that failed, or takes one the customer makes.",
  "Access your payouts or bank account",
  "Store raw card data",
];

/** The inner box: the two lists on the page ground, inside the card, as Capsomer's permission lists. */
function AccessDisclosure() {
  return (
    <div className="fh-connect-note">
      <PermissionList
        id="connect-can"
        heading="What Foxhound Can Do"
        items={CONNECTION_CAN}
        allowed
      />
      <PermissionList
        id="connect-cannot"
        heading="What Foxhound Can Never Do"
        items={CONNECTION_CANNOT}
        allowed={false}
      />
    </div>
  );
}

const OWNER_REQUIRED_MESSAGE =
  "Only an owner can connect live Stripe to this business. Ask the owner to connect it.";

const TEST_ACCOUNT_MESSAGE =
  "This is your test account. It only works with Stripe test data. To connect live Stripe, switch to your business in the menu at the top, or add one.";

const SUPPORT = <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>;
const ADD_BUSINESS = { label: "Add a business", to: ADD_ACCOUNT_PATH };
const CONNECT_AGAIN = { label: "Connect again", to: "/connect" };
const TO_CONSOLE = { label: "Go to console", to: "/console" };

// A page for every code /stripe-app/installed sends here: what happened, and the one next step.
// stripe_account_already_connected names no account, so it tells nobody whose ledger holds it.
const REFUSALS: Record<
  string,
  { title: string; body: ReactNode; next: { label: string; to: string } }
> = {
  denied: {
    title: "Stripe Is Not Connected",
    body: "You canceled on Stripe, so nothing changed.",
    next: CONNECT_AGAIN,
  },
  install_expired: {
    title: "That Approval Expired",
    body: "It waited more than 30 minutes, or was already used.",
    next: CONNECT_AGAIN,
  },
  install_not_here: {
    title: "No Approval Waiting Here",
    body: "If you approved Foxhound in another browser, sign in there. You can also connect again here.",
    next: CONNECT_AGAIN,
  },
  token_exchange_failed: {
    title: "Stripe Did Not Connect",
    body: <>Stripe could not complete the connection. If it happens again, email {SUPPORT}.</>,
    next: CONNECT_AGAIN,
  },
  stripe_account_already_connected: {
    title: "Connected to Another Business",
    body: (
      <>
        This Stripe account is already connected to another business on Foxhound. If you did not
        connect it, email {SUPPORT} with your business name.
      </>
    ),
    next: { label: "Connect a different Stripe account", to: "/connect" },
  },
  already_connected: {
    title: "Already Connected",
    body: "This Stripe account is already connected to your business. Nothing changed.",
    next: TO_CONSOLE,
  },
  has_stripe: {
    title: "This Business Already Has Stripe",
    body: "Each business on Foxhound has one live Stripe account. Add another business for this one.",
    next: ADD_BUSINESS,
  },
  owner_required: {
    title: "Ask the Owner to Connect",
    body: OWNER_REQUIRED_MESSAGE,
    next: TO_CONSOLE,
  },
  test_account: {
    title: "This Is a Test Account",
    body: TEST_ACCOUNT_MESSAGE,
    next: ADD_BUSINESS,
  },
};
const REFUSAL_FALLBACK = REFUSALS.token_exchange_failed;

const PLACE_LABELS: Record<InstallPlace, string> = {
  live: "Connect Stripe",
  test: "Connect Stripe test mode",
  sandbox: "Connect a Stripe sandbox",
};

/** The other places, as quiet links under one line saying what a test install is. */
function OtherPlaces({ places }: { places: InstallPlace[] }) {
  if (places.length === 0) return null;
  return (
    <Form method="post" className="fh-connect-try fh-small fh-quiet">
      <p>
        Using Stripe test mode or a sandbox? It gets a test account of its own, which sends no
        emails and bills nothing.
      </p>
      <div className="cap-cluster" data-gap="4">
        {places.map((place) => (
          <button key={place} type="submit" className="cap-link-btn" name="place" value={place}>
            {PLACE_LABELS[place]}
          </button>
        ))}
      </div>
    </Form>
  );
}

export default function Connect({ loaderData, actionData }: Route.ComponentProps) {
  const busy = useNavigation().state !== "idle";
  const { hint, places, adding, hasAccount, accountName } = loaderData;

  if (loaderData.error) {
    const refusal = Object.hasOwn(REFUSALS, loaderData.error)
      ? REFUSALS[loaderData.error]
      : REFUSAL_FALLBACK;
    return (
      <ConnectFrame>
        <AuthHeading title={refusal.title} subtitle={refusal.body} />
        <ButtonLink to={refusal.next.to} variant="primary" block>
          {refusal.next.label}
        </ButtonLink>
      </ConnectFrame>
    );
  }

  const testPlaces = places.filter(isTestPlace);
  // Stripe is connected to this account. Never a dead end: test mode and a sandbox can still be connected from here,
  // each to a test account of its own, and another live Stripe account goes on a new Foxhound account.
  if (loaderData.hasConnection && !adding) {
    return (
      <ConnectFrame>
        <AuthHeading title="Stripe Connected" subtitle={accountName ?? undefined} />
        <ButtonLink to="/console" variant="primary" block>
          Go to console
        </ButtonLink>
        <OtherPlaces places={testPlaces} />
        {loaderData.isOwner && !loaderData.testAccount ? (
          <p className="fh-connect-fine fh-tiny fh-quiet">
            Another live Stripe account? <AuthLink to={ADD_ACCOUNT_PATH}>Add a business</AuthLink>
          </p>
        ) : null}
      </ConnectFrame>
    );
  }

  // Live mode joins an account: a new one named here, or the active one, which only its owner may connect.
  const naming = !hasAccount || adding;
  const offered = places.filter(
    (place) => place !== "live" || naming || (loaderData.isOwner && !loaderData.testAccount),
  );
  // The place the visitor came for, else live. A test install makes its own account, so it needs no name.
  const main = hint && offered.includes(hint) ? hint : offered[0];
  const others = offered.filter((place) => place !== main && !(naming && place === "live"));
  const why = !offered.includes("live") && places.includes("live");
  return (
    <ConnectFrame>
      <AuthHeading
        title={adding ? "Add a Business" : "Connect Stripe"}
        subtitle="You approve Foxhound on Stripe and come right back. Nothing is sent to a customer until you turn recovery on."
      />
      {why ? (
        <p className="fh-mb-6 fh-small fh-text">
          {loaderData.isOwner ? TEST_ACCOUNT_MESSAGE : OWNER_REQUIRED_MESSAGE}
        </p>
      ) : null}
      {main ? (
        <Form method="post" className="fh-connect-form">
          {actionData?.error ? <Alert tone="crit">{actionData.error}</Alert> : null}
          {adding ? <input type="hidden" name="intent" value="add-account" /> : null}
          {naming && main === "live" ? (
            // The browser's required check, with no "Required" marker: this form has one field.
            <TextField
              id="connect-account-name"
              label="Business name"
              help="Your customers see it as the sender of each email."
              name="name"
              autoComplete="organization"
              required
              showRequired={false}
            />
          ) : null}
          <Button type="submit" variant="primary" pending={busy} block name="place" value={main}>
            {PLACE_LABELS[main]}
          </Button>
        </Form>
      ) : (
        <p className="fh-small fh-quiet">
          The Stripe App is not configured in this environment yet.
        </p>
      )}
      {/* Whose Foxhound account this Stripe account joins: a person signed in as someone else sees it here. */}
      <p className="fh-connect-fine fh-tiny fh-quiet">
        Signed in as {loaderData.email}.
        {!naming && main === "live" && accountName ? ` Stripe connects to ${accountName}.` : null}
      </p>
      <AccessDisclosure />
      <OtherPlaces places={others} />
      {hasAccount ? null : (
        <p className="fh-auth-after fh-tiny fh-quiet">
          Not ready? <AuthLink to="/demos/recovery">See a demo first</AuthLink>
        </p>
      )}
    </ConnectFrame>
  );
}
