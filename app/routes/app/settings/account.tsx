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
import { MEMBER_ROLE } from "~/lib/auth/roles";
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
import { noindexMeta } from "~/lib/seo/meta";
import { errorMessage, scrubText } from "@dustinedwards/site-runtime/log";

// The three context fields feed the recovery email prompt ("Merchant context: ..." in recovery/email-generation.ts). They are written through applyIntelligenceContext, the one writer the merchant's agent tool shares, and the name through buildAccountProfileUpdate. "Cancel account" keeps billing records, and the record of recovered payments the fees are billed on. Sign out is a button that posts.

export const meta = noindexMeta("My account - Foxhound");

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
      // The address the passkey providers are told (the Signal API), only on this person's own page: an admin's view names someone else's passkeys.
      signalAs: auth.isDemo || auth.viewingAs ? null : { id: auth.userId, email: auth.email },
    },
    account,
    cancelledAt: account.cancelledAt,
    userEmail: auth.email,
    // Every account this person owns, which a deletion clears, so the confirmation can say which. From the session's memberships, so this loader reads no other account's rows.
    ownedAccountNames: ownedAccountNames(auth.memberships),
    // The theme this account stores, which is the one the root drew the page in: accounts.theme is NOT NULL, so for a signed-in merchant resolveThemePreference always takes it (lib/theme.ts).
    theme: isThemeChoice(account.theme) ? account.theme : DEFAULT_THEME,
    // Only the owner may cancel the account; the action enforces it, this only decides whether to draw the control (team.tsx does the same).
    isOwner: auth.membership.role === MEMBER_ROLE.OWNER,
    // Whether the owner may remove this account as a test account (lib/auth/remove-test-account.server.ts).
    removableTestAccount:
      auth.membership.role === MEMBER_ROLE.OWNER && !auth.isDemo && !auth.viewingAs
        ? await removableTestAccountDetails(db, accountId)
        : null,
    // The demo saves nothing, the theme included (lib/settings/theme-choice.ts).
    isDemo: auth.isDemo,
  };
}

/** The Sign-in panel's lists: this person's passkeys, as site-runtime's accountPasskeys gives them, each with its credential id for the Signal API on removal; and which of Google and Apple are joined. Read from Better Auth's tables by the session's user (as delete-account.server.ts does), not through accountPasskeys's own session read, which an admin's read-only view does not have. The demo changes nothing, so it lists none. */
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

/** Where this person is signed in, from Better Auth's own list, which wants a sign-in from the last 10 minutes: "stale" until then, and the panel asks for one, as adding a passkey does. The demo and an admin's read-only view list none: the request's session is not this person's. */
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
  // Changing the email, signing a device out and deleting the account: site-runtime's accountFormAction, the same on
  // every site (a sign-in from the last 10 minutes for each; a deletion runs Foxhound's hooks, then lands on "/").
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
      // One save for the name and the three context fields. Each context field is passed only when the form carries it (`formData.has(...)`): a Customer Type with no radio chosen posts nothing and leaves the stored value alone, where reading it as blank would clear it.
      const name = String(form.get("name") ?? "").trim();
      if (!name) {
        // An empty name is refused before anything is written: the name is the business's name in the header and in every recovery email's prompt.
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
        // ONE BATCH, all or nothing: the name's update rides in the context's batch. The context's MRR check refuses before anything is committed, so a refused save writes nothing, the name included.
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
        // A failed update answers with the SaveBar line, not an error page. The whole error is logged, stack included; it carries no form values.
        console.error("account settings write failed:", scrubText(errorMessage(err)));
        return data<ActionResult>({ intent, ok: false }, { status: 500 });
      }
      return data<ActionResult>({ intent, ok: true });
    }
    case "cancel-account": {
      // OWNER ONLY, refused before any read or write. Canceling disconnects every Stripe connection and stops all recovery on the account, so a member never does it (same shape as team.tsx's gate).
      if (auth.membership.role !== MEMBER_ROLE.OWNER) {
        return data<ActionResult>(
          {
            intent,
            ok: false,
            error: "Only the account owner can cancel the account.",
          },
          { status: 403 },
        );
      }
      // Canceling an account is on the HUMAN-FOREVER denylist: no agent tool reaches it.
      const outcome = await cancelMerchant(env, accountId);
      // Move this session to another account the caller holds, if any. With none left, the marker is cleared and the app shell lands them on the signed-in empty state at /connect, as an accountless session does.
      const session = await getSession(env, request);
      if (session) {
        const remaining = (await listMemberships(db, auth.userId)).filter(
          (m) => m.accountId !== accountId,
        );
        if (remaining.length > 0) {
          await setSessionActiveAccount(db, session.session.id, remaining[0].accountId);
        }
      }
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
      if (auth.membership.role !== MEMBER_ROLE.OWNER) {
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
      // A sign-in from the last 10 minutes, as deleting the person's account asks.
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
      // A second submit (another tab, a double click) finds its own removal done, and lands as the first did.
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
      // The session moves to the person's next account, or with none left to /connect.
      const [next] = await listMemberships(db, auth.userId);
      const session = await getSession(env, request);
      if (next && session) await setSessionActiveAccount(db, session.session.id, next.accountId);
      return redirect(next ? "/console" : "/connect");
    }
    default:
      return data<ActionResult>(
        { intent, ok: false, error: "Unknown settings action." },
        { status: 400 },
      );
  }
}

export default function AccountSettings({ loaderData, actionData }: Route.ComponentProps) {
  const {
    account,
    cancelledAt,
    userEmail,
    ownedAccountNames,
    theme,
    isOwner,
    removableTestAccount,
    isDemo,
  } = loaderData;
  const result = actionData as ActionResult | undefined;

  return (
    <SettingsLayout renderLink={routerRenderLink} title="My account">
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
              cancelledAt={cancelledAt}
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
