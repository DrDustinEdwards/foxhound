// Ambient secrets not declared in cloudflare.config.ts (never committed as real
// values; set with `cf workers secrets`). Declaration-merges with the generated
// Env interface in .cloudflare/types. Non-secret config (BETTER_AUTH_URL,
// TURNSTILE_SITE_KEY) lives in cloudflare.config.ts `env` and is typed by `cf workers types`.
// The family's own (maintenance, admins, Access, the admin idle key, the operator
// and Carrel keys, Anthropic, Turnstile, and the Stripe App reviewer's sign-in code
// REVIEW_SIGN_IN_EMAIL, REVIEW_SIGN_IN_CODE, REVIEW_SIGN_IN_UNTIL) are site-runtime's SiteSecrets.
type SiteSecrets = import("@dustinedwards/site-runtime/worker").SiteSecrets;

interface Env extends SiteSecrets {
  // Extra exact callbacks a merchant MCP client registration may name, space or
  // comma separated, beside site-runtime's DCR_CALLBACKS (registerClient). A
  // plain list of https URLs, not a secret.
  DCR_REDIRECT_URIS?: string;
  SENTRY_DSN?: string;
  // The seed of the ToolCallLog chain's Ed25519 signing key (site-runtime ./audit-log 0.85, which requires it).
  // Minted by the deploy (devkit worker-deploy `generated-secrets`), never shown.
  AUDIT_SIGNING_KEY: string;
  // Reading errors back for /admin/platform/errors (J48). The DSN only sends;
  // listing issues needs a Sentry auth token with event:read and the
  // organization's slug. Either unset => the page says it cannot read them.
  // The token is sent only to the sentry.io API named by the DSN's region,
  // and is never rendered or logged (app/lib/admin/errors.server.ts).
  SENTRY_AUTH_TOKEN?: string;
  SENTRY_ORG?: string;
  // Better Auth signing key. Required in real environments; absent locally is
  // tolerated (dev-only default) but flagged.
  BETTER_AUTH_SECRET?: string;
  // Google sign-in (C3). Offered only when both id and secret are present;
  // otherwise the Google path is cleanly inert. The client id is public but kept
  // ambient (not a committed var) so its type stays `string | undefined` rather
  // than an empty-string literal.
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  // Sign in with Apple, offered only when all four are set: the Services ID, the
  // team, and the Sign in with Apple key's id and PEM, from which site-runtime
  // ./apple-secret signs the client secret (./sign-in).
  APPLE_CLIENT_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
  // Extra inboxes the owner-only admin email send (app/lib/admin/email-send.server.ts)
  // may mail, comma separated. Unset => only the acting admin's own address.
  // A plain list of the owner's own test inboxes; never a customer's address.
  ADMIN_EMAIL_TEST_RECIPIENTS?: string;

  // ---- Phase 4a: Stripe Connect + token encryption ----
  // AES-256-GCM key for encrypting connected-account Stripe tokens at rest.
  // 64 hex chars (32 bytes). Decrypted tokens are NEVER logged. This is the
  // ACTIVE key: everything new is encrypted under it.
  ENCRYPTION_KEY?: string;
  // The active key's id, written into every ciphertext as `v1:<keyId>:...` so a
  // decrypt can resolve the right key instead of guessing (312). OPTIONAL and
  // defaults to "k1", which is why the already-set ENCRYPTION_KEY secret keeps
  // working with no config change.
  ENCRYPTION_KEY_ID?: string;
  // DECRYPT-ONLY previous keys as "id:hex,id:hex", set during a rotation so rows
  // written under the old key still read while the re-encrypt writer moves them
  // (app/lib/stripe/key-rotation.server.ts). Never used to encrypt. Dropped once
  // that writer reports nothing left on old keys. The full runbook is in the
  // header of app/lib/stripe/encryption.ts.
  ENCRYPTION_KEYS_OLD?: string;
  // HMAC key for the links Foxhound emails (/p/, /u/, /e/), 64 hex chars, kept
  // apart from ENCRYPTION_KEY (app/lib/http/signed-token.ts). OPTIONAL: unset,
  // links are signed with ENCRYPTION_KEY as before; set, new links use it and
  // links signed with ENCRYPTION_KEY still verify.
  EMAIL_TOKEN_KEY?: string;
  // Foxhound's Stripe platform secret key. Used for the
  // Connect OAuth token exchange, account retrieve, and webhook constructEvent.
  STRIPE_SECRET_KEY?: string;
  // The Stripe App's publishing account (not Foxhound's platform: a Connect platform can't publish an app). Its keys
  // exchange and refresh each install's OAuth tokens: STRIPE_APP_LIVE_SECRET_KEY for live installs,
  // STRIPE_APP_TEST_SECRET_KEY (that account's test-mode key) for installs in a merchant's test mode, and
  // STRIPE_TEST_SECRET_KEY (the key of the app's managed sandbox) for installs in a merchant's sandbox. Each key needs
  // Write on Connect OAuth.
  STRIPE_APP_LIVE_SECRET_KEY?: string;
  STRIPE_APP_TEST_SECRET_KEY?: string;
  // The app's public install links from its page in the Stripe Apps dashboard (client_id and redirect_uri included,
  // no state): live mode, test mode and sandbox. The Connect Stripe buttons send people there
  // (app/lib/stripe-app/install.ts); a place with no link is not offered.
  STRIPE_APP_INSTALL_URL?: string;
  STRIPE_APP_TEST_INSTALL_URL?: string;
  STRIPE_APP_SANDBOX_INSTALL_URL?: string;
  STRIPE_TEST_SECRET_KEY?: string;
  // The Stripe App's signing secret (absec_, app settings > Signing secret): verifies the Dashboard extension's
  // calls to /api/stripe-app/*. Unset, those routes answer 503.
  STRIPE_APP_SECRET?: string;
  // Stripe Connect OAuth client id (ca_...). Public-ish but kept ambient.
  STRIPE_CLIENT_ID?: string;
  // Webhook signing secrets (consumed in Phase 4c; declared here so the sig
  // helper types cleanly). Connected-account endpoint + platform endpoint.
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PLATFORM_WEBHOOK_SECRET?: string;
  // The Stripe App's publishing account's Connect endpoints (same URL as STRIPE_WEBHOOK_SECRET's): its live
  // installs' events (STRIPE_APP_WEBHOOK_SECRET), its test-mode installs' events (STRIPE_APP_TEST_WEBHOOK_SECRET, the
  // endpoint made in that account's test mode) and its sandbox installs' events (STRIPE_TEST_WEBHOOK_SECRET, the
  // endpoint made in the app's managed sandbox). docs.stripe.com/stripe-apps/handling-modes says which gets what.
  STRIPE_APP_WEBHOOK_SECRET?: string;
  STRIPE_APP_TEST_WEBHOOK_SECRET?: string;
  STRIPE_TEST_WEBHOOK_SECRET?: string;
  // The merchant MCP's list-only test key for the daily live check
  // (app/lib/mcp/handler.server.ts, site-runtime probeDoor): it lists the read
  // tools and runs none, and it never resolves to an account. OPTIONAL: unset,
  // /mcp admits only merchant keys, as before.
  MCP_PROBE_KEY?: string;

  // ---- Phase 4c: email pipeline (Dustin-provisioned; wrangler bindings added
  // once the queue exists + Email Service is enabled on the zone). Declared
  // ambient + optional so the code is guarded and deploy stays green until then.
  // The send binding shape is a Foxhound adapter; the real Email Service call is
  // finalized in Phase 8 when the binding is live.
  EMAIL?: EmailSendBinding;

  // Amazon SES, for merchants who send from their own domain (app/lib/email/ses.ts; setup in aws/README.md): the IAM
  // user's access key, and the secret EventBridge sends to /webhooks/ses. OPTIONAL: with any of the three unset,
  // /settings/email says the feature is not available yet and all mail goes through EMAIL.
  SES_ACCESS_KEY_ID?: string;
  SES_SECRET_ACCESS_KEY?: string;
  SES_EVENTS_SECRET?: string;
}

// Foxhound's adapter shape over the Cloudflare Email Service send binding. The
// concrete binding call lives only in app/lib/email/send.ts and is finalized when
// Email Service is enabled (Phase 8).
//
// `text` is the plain-text part (J02): the Email Service send builder accepts
// `text` beside `html` (workerd's EmailReplyMessageBuilder), and every message
// Foxhound sends carries both, rendered from one Capsomer template.
interface EmailSendMessage {
  /** The Email Service builder's `EmailAddress` (developers.cloudflare.com/email-service/api/send-emails/workers-api/). */
  from: { email: string; name: string };
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Reply-To (J03). The Email Service builder's own field: `replyTo?: string |
   *  EmailAddress` (developers.cloudflare.com/email-service/api/send-emails/workers-api/). */
  replyTo?: string;
  headers?: Record<string, string>;
}
interface EmailSendBinding {
  send(message: EmailSendMessage): Promise<{ id?: string; messageId?: string } | void>;
}

declare module "virtual:islands" {
  export const SITE_SCRIPT: Readonly<{
    src: string;
    integrity?: string;
    crossOrigin?: "anonymous";
  }>;
}

// The Worker carries the share card's fonts as binary modules (Vite plugin 2 and cf bundle a `.bin` import as the
// file's bytes, the way wrangler's Data rule did).
declare module "*.bin" {
  const bytes: ArrayBuffer;
  export default bytes;
}
