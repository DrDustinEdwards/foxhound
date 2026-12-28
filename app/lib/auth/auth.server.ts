import { authRateLimiterOf } from "~/lib/bindings.server";
import { EMAIL_CONFIRM_PATH, signInOptions } from "@dustinedwards/site-runtime/sign-in";
import { accountOptions } from "@dustinedwards/site-runtime/sign-in-form";
// The minimal build (no Kysely): the database is the Drizzle adapter.
import { betterAuth } from "better-auth/minimal";
import { drizzleAdapter } from "better-auth/adapters/drizzle";

import { getDb, type Db } from "~/db/client";
import { sourceAtSignup } from "~/lib/signup-source.server";
import * as authSchema from "~/db/auth-schema";

import { signInSessionHooks } from "./active-account";
import { endDemoOnSignIn } from "./demo-sign-in.server";
import { accountDeletionHooks } from "./delete-account.server";
import { authOptions, withSignIn } from "./options";
import {
  mailSecurityNotice,
  sendEmailChange,
  sendSignInLinkEmail,
  throwUnlessSent,
} from "./send-auth-email";

// The family's one sign-in (site-runtime ./sign-in): a passkey first, an
// emailed link and code before one exists (Turnstile on it), Google and Apple,
// no passwords. Env inputs are listed in docs/auth/README.md.

async function buildAuth(env: Env) {
  const db = getDb(env);
  const signIn = await signInOptions(env, {
    siteName: "Foxhound",
    social: true,
    // A refused send throws by name (the link cut out), so it is not silent;
    // Better Auth answers the form the same way whether or not an address exists.
    sendMagicLink: async ({ email, url, token, code }) =>
      throwUnlessSent(
        "sign-in link email",
        await sendSignInLinkEmail(env, { to: email, url, token, code }),
      ),
    emailLimiter: authRateLimiterOf(env),
    // auth_events: the security history on /settings/account, /health's spike
    // check and the new-device and recovery notices read it.
    eventsDb: env.DB,
    // Each session keeps its rough place and a device id, for the signed-in
    // devices list and the new-device notice.
    sessionDetails: true,
    sendSecurityNotice: (_kind, { user, detail }) => mailSecurityNotice(env, user.email, detail),
  });

  const google = signIn.socialProviders.google;
  const options = withSignIn(signIn);
  const account = accountOptions({
    confirmPath: EMAIL_CONFIRM_PATH,
    sendEmailChange: (mail) => sendEmailChange(env, mail),
    ...accountDeletionHooks(env),
  });
  return betterAuth({
    ...options,
    databaseHooks: {
      ...options.databaseHooks,
      user: userHooks(db),
      session: signInSessionHooks(db),
    },
    plugins: [...options.plugins, endDemoOnSignIn],
    // Changing the address and deleting the account (site-runtime's accountOptions, with Foxhound's deletion in
    // its hooks). Its disabledPaths add /send-verification-email and /delete-user to the sign-in's own.
    ...account,
    // accountOptions sets `user` too; both halves are kept.
    user: { ...options.user, ...account.user },
    disabledPaths: [...options.disabledPaths, ...account.disabledPaths],
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, { provider: "sqlite", schema: authSchema }),
    socialProviders: {
      ...signIn.socialProviders,
      // Google returns to /auth/google/callback, which forwards into the Better
      // Auth handler, so the redirect_uri, the token exchange and the state
      // cookie check all agree.
      ...(google
        ? { google: { ...google, redirectURI: `${env.BETTER_AUTH_URL}/auth/google/callback` } }
        : {}),
    },
  });
}

/** options.ts's refusal of a disposable address, then the new user's signup source (signup-source.ts). */
export function userHooks(db: Db) {
  const refuse = authOptions.databaseHooks.user.create.before;
  return {
    create: {
      before: async (user: { email: string }, context?: { request?: Request } | null) => {
        await refuse(user as Parameters<typeof refuse>[0]);
        if (!context?.request) return;
        const signupSource = await sourceAtSignup(db, context.request, user.email);
        return { data: { ...user, signupSource } };
      },
    },
  };
}

type Auth = Awaited<ReturnType<typeof buildAuth>>;

// One finished instance per env object (Apple's client secret is signed on each
// build). Never a build in flight: Workers refuses to settle a promise in a
// request other than the one that made it ("This promise was created by a
// request that has since ended"), so requests on a cold isolate each build.
const cache = new WeakMap<Env, Auth>();

export async function getBetterAuth(env: Env): Promise<Auth> {
  const existing = cache.get(env);
  if (existing) return existing;
  const auth = await buildAuth(env);
  cache.set(env, auth);
  return auth;
}
