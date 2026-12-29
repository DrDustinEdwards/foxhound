// Secrets not declared in cloudflare.config.ts (set with `cf workers secrets`). The family's own are site-runtime's SiteSecrets.
type SiteSecrets = import("@dustinedwards/site-runtime/worker").SiteSecrets;

interface Env extends SiteSecrets {
  // Extra exact callbacks an MCP client registration may name, space or comma separated, beside site-runtime's DCR_CALLBACKS.
  DCR_REDIRECT_URIS?: string;
  SENTRY_DSN?: string;
  // Seed of the ToolCallLog chain's Ed25519 signing key, minted by the deploy and never shown.
  AUDIT_SIGNING_KEY: string;
  // Reading errors back for /admin/platform/errors needs a token with event:read and the org slug; the DSN only sends. The token goes only to sentry.io and is never rendered or logged.
  SENTRY_AUTH_TOKEN?: string;
  SENTRY_ORG?: string;
  // Better Auth signing key; a dev-only default locally.
  BETTER_AUTH_SECRET?: string;
  // Google sign-in, offered only when both are set.
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  // Sign in with Apple, offered only when all four are set.
  APPLE_CLIENT_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
  // Extra inboxes the owner-only admin email send may mail, comma separated: the owner's own test inboxes, never a customer's. Unset, only the acting admin's address.
  ADMIN_EMAIL_TEST_RECIPIENTS?: string;

  // AES-256-GCM key (64 hex chars) for connected-account Stripe tokens. Everything new is encrypted under it; decrypted tokens are NEVER logged.
  ENCRYPTION_KEY?: string;
  // Written into every ciphertext as `v1:<keyId>:`. Defaults to "k1".
  ENCRYPTION_KEY_ID?: string;
  // Decrypt-only previous keys "id:hex,id:hex" during a rotation; never used to encrypt. Runbook: app/lib/stripe/encryption.ts.
  ENCRYPTION_KEYS_OLD?: string;
  // HMAC key for emailed links (/p/, /u/, /e/). Unset, ENCRYPTION_KEY signs; set, links it signed still verify.
  EMAIL_TOKEN_KEY?: string;
  // Foxhound's Stripe platform secret key.
  STRIPE_SECRET_KEY?: string;
  // The Stripe App publishing account's keys, exchanging install tokens for live, test-mode and (STRIPE_TEST_SECRET_KEY) sandbox installs. Each needs Write on Connect OAuth.
  STRIPE_APP_LIVE_SECRET_KEY?: string;
  STRIPE_APP_TEST_SECRET_KEY?: string;
  // The app's public install links, with no state; a place with no link is not offered.
  STRIPE_APP_INSTALL_URL?: string;
  STRIPE_APP_TEST_INSTALL_URL?: string;
  STRIPE_APP_SANDBOX_INSTALL_URL?: string;
  STRIPE_TEST_SECRET_KEY?: string;
  // The Stripe App's signing secret (absec_) for /api/stripe-app/*; unset, those answer 503.
  STRIPE_APP_SECRET?: string;
  STRIPE_CLIENT_ID?: string;
  // Connected-account and platform webhook signing secrets.
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PLATFORM_WEBHOOK_SECRET?: string;
  // The publishing account's endpoints: live, test-mode and sandbox (STRIPE_TEST_WEBHOOK_SECRET) installs.
  STRIPE_APP_WEBHOOK_SECRET?: string;
  STRIPE_APP_TEST_WEBHOOK_SECRET?: string;
  STRIPE_TEST_WEBHOOK_SECRET?: string;
  // The merchant MCP's list-only key for the daily live check: lists read tools, runs none, resolves to no account.
  MCP_PROBE_KEY?: string;

  EMAIL?: EmailSendBinding;

  // The Slack app's and the Intercom app's own credentials. Settings, Integrations offers each only when its secrets are set.
  SLACK_CLIENT_ID?: string;
  SLACK_CLIENT_SECRET?: string;
  SLACK_SIGNING_SECRET?: string;
  INTERCOM_CLIENT_ID?: string;
  INTERCOM_CLIENT_SECRET?: string;

  // Amazon SES, for merchants' own domains. With any of the three unset, /settings/email says it is unavailable and all mail goes through EMAIL.
  SES_ACCESS_KEY_ID?: string;
  SES_SECRET_ACCESS_KEY?: string;
  SES_EVENTS_SECRET?: string;
}

// Foxhound's shape over the Email Service send binding.
interface EmailSendMessage {
  /** The Email Service builder's `EmailAddress`. */
  from: { email: string; name: string };
  to: string;
  subject: string;
  html: string;
  text: string;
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

// The share card's fonts, bundled as binary modules.
declare module "*.bin" {
  const bytes: ArrayBuffer;
  export default bytes;
}
