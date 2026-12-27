import { data, redirect } from "react-router";
import { eq } from "drizzle-orm";
import "capsomer/banner.css";
import "capsomer/segmented.css";
import "capsomer/select.css";

import {
  accountSessions,
  passkeyLastUsed,
  passkeyRows,
  requireFreshSession,
  securityHistory,
  SessionNotFresh,
  signInMethods,
} from "@dustinedwards/site-runtime/sign-in";

import "capsomer/inline-confirm.css";
import {
  SignInMethodsPanel,
  type SignedInDevices,
  type SignInSettings,
} from "~/components/sign-in-settings";
import { SettingsLayout } from "capsomer/react/settings-row";
import { routerRenderLink } from "capsomer/react/link";
import { account as authAccount, getDb, passkey } from "~/db";
import { accountPost, accountScope } from "~/lib/auth/context";
import { applyIntelligenceContext, MRR_ERROR } from "~/lib/settings/apply.server";
import { buildAccountProfileUpdate } from "~/lib/settings/persist.server";
import { getAccount } from "~/lib/settings/queries.server";
import { cancelMerchant } from "~/lib/admin/merchant-cancel.server";
import { getBetterAuth, getSession, listMemberships, setSessionActiveAccount } from "~/lib/auth";
import type { AuthContext } from "~/lib/auth/context";
import { ownedAccountNames } from "~/lib/auth/deletion-copy";
import {
  removableTestAccountDetails,
  removeTestAccount,
} from "~/lib/auth/remove-test-account.server";
import { accountFormAction } from "@dustinedwards/site-runtime/sign-in-form";
import { isOwner } from "~/lib/auth/roles";
import { isThemeChoice } from "capsomer/theme-server";
import { DEFAULT_THEME } from "~/lib/theme";

import type { Route } from "./+types/account";
import {
  Appearance,
  ChangeEmail,
  DangerZone,
  ProfileForm,
  SignedIn,
  type ActionResult,
} from "~/components/account-settings-parts";
import { noindexMeta } from "~/lib/seo/noindex";
import { errorMessage, scrubText } from "@dustinedwards/site-runtime/log";

// The three context fields feed the recovery email prompt and are written through applyIntelligenceContext, the writer the merchant's agent tool shares. "Cancel account" keeps billing records and the recovered payments the fees are billed on.

export const meta = noindexMeta("My Account - Foxhound");

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env, auth, db, accountId } = accountScope(context);
  const account = await getAccount(db, accountId);
  if (!account) throw new Response("Not Found", { status: 404 });
  return {
    signIn: {
      ...(await signInSettings(env, auth.userId, auth.isDemo)),
      devices: await devicesOrStale(env, request, auth),
      history:
        auth.isDemo || auth.viewingAs
          ? null
          : await securityHistory(env.DB, auth.userId, SECURITY_HISTORY_SHOWN),
      // For the passkey Signal API, only on this person's own page: an admin's view names someone else's passkeys.
      signalAs: auth.isDemo || auth.viewingAs ? null : { id: auth.userId, email: auth.email },
    },
    account,
    userEmail: auth.email,
    // For the deletion confirmation. From the session's memberships, so no other account's rows are read.
    ownedAccountNames: ownedAccountNames(auth.memberships),
    // accounts.theme is NOT NULL, so a signed-in merchant's stored theme is what the root drew.
    theme: isThemeChoice(account.theme) ? account.theme : DEFAULT_THEME,
    // The action enforces it; this only decides whether to draw the control.
    isOwner: isOwner(auth.membership),
    removableTestAccount:
      isOwner(auth.membership) && !auth.isDemo && !auth.viewingAs
        ? await removableTestAccountDetails(db, accountId)
        : null,
    // The demo saves nothing, the theme included.
    isDemo: auth.isDemo,
  };
}

/** Read from Better Auth's tables by the session's user, not through accountPasskeys's session read, which an admin's read-only view does not have. The demo lists none. */
async function signInSettings(
  env: Env,
  userId: string,
  isDemo: boolean,
): Promise<Omit<SignInSettings, "devices" | "history" | "signalAs">> {
  const methods = signInMethods(env, { social: true });
  const offered = [
    methods.google ? { id: "google" as const, label: "Google" } : null,
    methods.apple ? { id: "apple" as const, label: "Apple" } : null,
  ].filter((p) => p !== null);
  if (isDemo)
    return {
      passkeys: [],
      providers: offered.map((p) => ({ ...p, accountId: null })),
    };
  const db = getDb(env);
  const [stored, lastUsed, joined] = await Promise.all([
    db
      .select({
        id: passkey.id,
        name: passkey.name,
        aaguid: passkey.aaguid,
        createdAt: passkey.createdAt,
        credentialId: passkey.credentialID,
      })
      .from(passkey)
      .where(eq(passkey.userId, userId)),
    passkeyLastUsed(env.DB, userId),
    db
      .select({ id: authAccount.id, providerId: authAccount.providerId })
      .from(authAccount)
      .where(eq(authAccount.userId, userId)),
  ]);
  const credentialOf = new Map(stored.map((p) => [p.id, p.credentialId]));
  const byProvider = new Map(joined.map((a) => [a.providerId, a.id]));
  return {
    passkeys: passkeyRows(stored, lastUsed).map((p) => ({
      ...p,
      credentialId: credentialOf.get(p.id) ?? "",
    })),
    providers: offered.map((p) => ({
      ...p,
      accountId: byProvider.get(p.id) ?? null,
    })),
  };
}

/** Better Auth's list wants a sign-in from the last 10 minutes: "stale" until then. The demo and an admin's view list none: the session is not this person's. */
async function devicesOrStale(
  env: Env,
  request: Request,
  auth: AuthContext,
): Promise<SignedInDevices> {
  if (auth.isDemo || auth.viewingAs) return null;
  return (await accountSessions(await getBetterAuth(env), request)) ?? "stale";
}

const SECURITY_HISTORY_SHOWN = 10;

const REMOVE_TEST_ACCOUNT_STALE =
  "Removing a test account needs a recent sign-in. Sign in again, then remove it.";

export async function action({ request, context }: Route.ActionArgs) {
  const { env, auth, db, accountId, form } = await accountPost(context, request);
  // Changing email, signing a device out and deleting the account: each needs a sign-in from the last 10 minutes.
  const shared = await accountFormAction(await getBetterAuth(env), request, form, {
    deletedLanding: "/",
  });
  if (shared) {
    return "location" in shared
      ? redirect(shared.location, { headers: shared.headers })
      : data<ActionResult>(shared.state, { status: shared.status });
  }
  const intent = String(form.get("intent") ?? "");

  switch (intent) {
    case "profile": {
      // Each context field is passed only when the form carries it: a Customer Type with no radio chosen posts nothing and must keep the stored value.
      const name = String(form.get("name") ?? "").trim();
      if (!name) {
        // The name is the business's name in the header and in every recovery email's prompt.
        return data<ActionResult>(
          {
            intent,
            ok: false,
            error: "Account name is required.",
            field: "name",
          },
          { status: 400 },
        );
      }
      const posted = (key: string) => (form.has(key) ? String(form.get(key)) : undefined);
      try {
        // One batch, all or nothing: a refused MRR writes nothing, the name included.
        const result = await applyIntelligenceContext(
          db,
          accountId,
          {
            merchantIndustry: posted("merchantIndustry"),
            primaryCustomerType: posted("primaryCustomerType"),
            merchantMrrSelfReported: posted("merchantMrrSelfReported"),
          },
          undefined,
          [buildAccountProfileUpdate(db, accountId, { name })],
        );
        if (!result.ok) {
          return data<ActionResult>(
            result.error === MRR_ERROR
              ? {
                  intent,
                  ok: false,
                  error: result.error,
                  field: "merchantMrrSelfReported",
                }
              : { intent, ok: false, error: result.error },
            { status: 400 },
          );
        }
      } catch (err) {
        // Logged whole, stack included; it carries no form values.
        console.error("account settings write failed:", scrubText(errorMessage(err)));
        return data<ActionResult>({ intent, ok: false }, { status: 500 });
      }
      return data<ActionResult>({ intent, ok: true });
    }
    case "cancel-account": {
      // Owner only, before any read or write: canceling disconnects Stripe and stops all recovery.
      if (!isOwner(auth.membership)) {
        return data<ActionResult>(
          {
            intent,
            ok: false,
            error: "Only the account owner can cancel the account.",
          },
          { status: 403 },
        );
      }
      // Human-only: no agent tool reaches this.
      const outcome = await cancelMerchant(env, accountId);
      // With no other account, the app shell lands them on the signed-in empty state at /connect.
      await moveToNextAccount(env, request, auth.userId, accountId);
      return data<ActionResult>({
        intent,
        ok: true,
        warning:
          outcome.deauthorizeErrors.length > 0
            ? "Account canceled. Revoking access at Stripe did not complete for every connection, so check your Stripe dashboard."
            : undefined,
      });
    }
    case "remove-test-account": {
      if (!isOwner(auth.membership)) {
        return data<ActionResult>(
          { intent, ok: false, error: "Only the account owner can remove a test account." },
          { status: 403 },
        );
      }
      if (form.get("confirm") !== "on") {
        return data<ActionResult>(
          { intent, ok: false, error: "Confirm, then remove the test account." },
          { status: 400 },
        );
      }
      // Needs a sign-in from the last 10 minutes.
      let fresh: { user: { id: string } } | null;
      try {
        fresh = await requireFreshSession(await getBetterAuth(env), request);
      } catch (err) {
        if (!(err instanceof SessionNotFresh)) throw err;
        fresh = null;
      }
      if (fresh?.user.id !== auth.userId) {
        return data<ActionResult>(
          { intent, ok: false, stale: true, error: REMOVE_TEST_ACCOUNT_STALE },
          { status: 403 },
        );
      }
      const removed = await removeTestAccount(env, {
        userId: auth.userId,
        email: auth.email,
        accountId,
        now: new Date(),
      });
      // A second submit finds the removal done, and lands as the first did.
      if (removed.status !== "removed" && removed.status !== "already_removed") {
        return data<ActionResult>(
          {
            intent,
            ok: false,
            error:
              "Only a test account made by a Stripe test-mode or sandbox install, never billed and never live, can be removed.",
          },
          { status: 409 },
        );
      }
      const next = await moveToNextAccount(env, request, auth.userId, accountId);
      return redirect(next ? "/console" : "/connect");
    }
    default:
      return data<ActionResult>(
        { intent, ok: false, error: "Unknown settings action." },
        { status: 400 },
      );
  }
}

async function moveToNextAccount(env: Env, request: Request, userId: string, leaving: string) {
  const db = getDb(env);
  const [next] = (await listMemberships(db, userId)).filter((m) => m.accountId !== leaving);
  const session = await getSession(env, request);
  if (next && session) await setSessionActiveAccount(db, session.session.id, next.accountId);
  return next;
}

export default function AccountSettings({ loaderData, actionData }: Route.ComponentProps) {
  const { account, userEmail, ownedAccountNames, theme, isOwner, removableTestAccount, isDemo } =
    loaderData;
  const result = actionData as ActionResult | undefined;

  return (
    <SettingsLayout renderLink={routerRenderLink} title="My Account">
      <div className="fh-mb-7-5">
        <ProfileForm account={account} result={result?.intent === "profile" ? result : undefined} />
      </div>

      <Appearance initial={theme} isDemo={isDemo} />

      <div className="fh-mt-7-5">
        <SignInMethodsPanel initial={loaderData.signIn} isDemo={isDemo} />
      </div>

      <div className="fh-mt-7-5">
        <section className="cap-panel">
          <div className="cap-panel-body">
            <SignedIn userEmail={userEmail} />
            {isDemo ? null : <ChangeEmail result={result} />}
            <DangerZone
              cancelledAt={account.cancelledAt}
              isOwner={isOwner}
              removableTestAccount={
                removableTestAccount ? { name: account.name, ...removableTestAccount } : null
              }
              ownedAccountNames={ownedAccountNames}
              result={result}
            />
          </div>
        </section>
      </div>
    </SettingsLayout>
  );
}
