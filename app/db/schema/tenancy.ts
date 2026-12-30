import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

import { bool, id, json, ts } from "./columns";

export const accounts = sqliteTable("accounts", {
  id: id(),
  name: text("name"),
  notificationEmail: text("notification_email"),
  slackWebhookUrl: text("slack_webhook_url"),
  digestEnabled: bool("digest_enabled"),
  recoveryNotificationsEnabled: bool("recovery_notifications_enabled"),
  sequenceCompleteNotificationsEnabled: bool("sequence_complete_notifications_enabled"),
  winbackNotificationsEnabled: bool("winback_notifications_enabled"),
  expiringCardNotificationsEnabled: bool("expiring_card_notifications_enabled"),
  onboardingCompleted: bool("onboarding_completed"),
  createdAt: ts("created_at"),
  mrrEstimateCents: integer("mrr_estimate_cents"),
  // merchant home currency for mrr_estimate_cents / merchant_mrr_self_reported
  currency: text("currency"),
  merchantIndustry: text("merchant_industry"),
  primaryCustomerType: text("primary_customer_type"),
  merchantMrrSelfReported: integer("merchant_mrr_self_reported"),
  slackNotificationsEnabled: bool("slack_notifications_enabled"),
  digestEmail: text("digest_email"),
  billingExempt: bool("billing_exempt").notNull().default(false),
  /** THE LIVE-SEND FLAG: per-account, DEFAULTING OFF, checked in processEmailJob immediately before sendJobEmail. It is the explicit kill switch for customer mail, and for charging customers' cards (cron/due-steps.ts recoveryOff). */
  liveSendsEnabled: bool("live_sends_enabled").notNull().default(false),
  /** When recovery was first on. NULL with the switch off: never turned on yet, so due steps wait instead of ending (cron/due-steps.ts), and turning it on starts them (settings/start-recovery.server.ts). */
  recoveryStartedAt: ts("recovery_started_at"),
  /** The "Email customers about failed one-time payments" switch on /settings/email. While off, a failed one-time
   *  payment is still recorded and shown, and no email is planned for it. */
  oneTimeEmailsEnabled: bool("one_time_emails_enabled").notNull().default(true),
  processingPaused: bool("processing_paused").notNull().default(false),
  // Why it is paused: 'brake' for the global brake, null for a human pause or none. Engage skips accounts already paused and release unpauses ONLY 'brake' rows, so lifting the brake never resumes a merchant paused on purpose.
  pauseReason: text("pause_reason"),
  // A PROCESSING gate only, never a billing gate: matured unbilled fees still bill after cancel unless the account is also billing_exempt (PRICING.md). accountBillingEligibleCondition deliberately ignores it.
  cancelledAt: ts("cancelled_at"),
  // When the owner deleted their account. The row survives, emptied of personal data, because billing joins it and its fee evidence hangs from its id; this stamp says why it is empty. Written only by app/lib/auth/delete-account.server.ts. Like cancelledAt it is NOT a billing gate: fees already earned stay owed.
  deletedAt: ts("deleted_at"),
  // Set when the account is emptied and cleared once its evidence files are gone from R2; the nightly retention run retries while it is set.
  evidenceCleanupPendingAt: ts("evidence_cleanup_pending_at"),
  // Foxhound's OWN Stripe account customer id for this merchant (PRICING.md rev 3: direct platform invoicing, not Connect application fees). Null until billing-setup runs; createPlatformInvoice refuses to charge without it.
  platformStripeCustomerId: text("platform_stripe_customer_id"),
  disputeProductDescription: text("dispute_product_description"),
  disputeShipsPhysical: bool("dispute_ships_physical"),
  // Auto-submit disputes (/settings/disputes). NULL reads as off. The disputes cron submits an unsubmitted dispute 24 hours before its deadline only while this is on, and writes the dispute's approval from the standing opt-in below.
  disputeAutoSubmit: bool("dispute_auto_submit"),
  // Who turned auto-submit on, and when: the standing approval an automatic submission's dispute_approvals row records. Cleared when it is turned off.
  disputeAutoSubmitByUserId: text("dispute_auto_submit_by_user_id"),
  disputeAutoSubmitByEmail: text("dispute_auto_submit_by_email"),
  disputeAutoSubmitAt: ts("dispute_auto_submit_at"),
  // The Disputes on/off switch on /settings/disputes. On by default; while off, dispute intake (webhook and manual import) creates no dispute.
  disputesEnabled: bool("disputes_enabled").notNull().default(true),
  auditLookbackDays: integer("audit_lookback_days"),
  auditAutoRun: bool("audit_auto_run"),
  theme: text("theme").notNull().default("dark"),
});

/** The tenant column every account-scoped table carries (proven by test/multi-account-isolation and test/cross-account-actions): the owning account, required. */
export const accountRef = () =>
  text("account_id")
    .notNull()
    .references(() => accounts.id);
/** The same column on a table whose row may belong to no account. */
export const optionalAccountRef = () => text("account_id").references(() => accounts.id);

export const accountMembers = sqliteTable(
  "account_members",
  {
    id: id(),
    accountId: accountRef(),
    // soft ref to Better Auth user.id; no enforced FK
    userId: text("user_id"),
    role: text("role").notNull(),
    invitedEmail: text("invited_email"),
    status: text("status").notNull(),
    // SHA-256 of the invite link's token (app/lib/auth/invites.ts).
    inviteToken: text("invite_token"),
    inviteExpiresAt: ts("invite_expires_at"),
    createdAt: ts("created_at"),
  },
  (t) => [
    index("account_members_account_idx").on(t.accountId),
    uniqueIndex("account_members_invite_token_uq").on(t.inviteToken),
    // Every signed-in request resolves its memberships by user. The partial unique index below cannot serve it: its status = 'active' filter does not match a bound parameter.
    index("account_members_user_idx").on(t.userId),
    // A user joins a given account AT MOST ONCE, and may join MANY accounts (a unique on (user_id, account_id), not on user_id alone, which would cap every user at one active membership). The application's accept-invite path enforces the same pair; the index moves it down to where a race cannot get past it. Pending invite rows carry a null user_id and status 'pending' and are excluded twice over. The read-checks in acceptInvite and createAccountForUser stay as fast paths; this is the backstop against a concurrent double-accept of the SAME account's invite.
    uniqueIndex("account_members_user_account_active_uq")
      .on(t.userId, t.accountId)
      .where(sql`${t.status} = 'active'`),
  ],
);

// The one first account a user creates at /connect, written in the same money batch as that account. Its unique user_id is the database's half of the `connect:first:<user>` idempotency key: if the Durable Object dies after D1 commits but before it records the key, the retry's batch is refused here and reports the account that already exists rather than minting a second.
export const accountFirstCreations = sqliteTable(
  "account_first_creations",
  {
    id: id(),
    userId: text("user_id").notNull(),
    accountId: accountRef(),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("account_first_creations_user_uq").on(t.userId),
    index("account_first_creations_account_idx").on(t.accountId),
  ],
);

export const stripeConnections = sqliteTable(
  "stripe_connections",
  {
    id: id(),
    accountId: accountRef(),
    stripeUserId: text("stripe_user_id").notNull(),
    // encrypted at rest by app code; never logged
    stripeAccessToken: text("stripe_access_token"),
    stripePublishableKey: text("stripe_publishable_key"),
    stripeScope: text("stripe_scope"),
    // How Foxhound reaches this Stripe account. "oauth": the website's Connect OAuth, whose encrypted token above is
    // the key. "app": a Stripe App install through the app's OAuth, whose token above is sealed JSON holding the
    // access token, the refresh token and when the access token expires (app/lib/stripe-app/tokens.server.ts).
    kind: text("kind", { enum: ["oauth", "app"] })
      .notNull()
      .default("oauth"),
    // False for an app install in a Stripe sandbox or test mode: its events and API calls are test mode, and it
    // belongs to a test account that is billing exempt and never emails customers.
    livemode: bool("livemode").notNull().default(true),
    name: text("name"),
    isPrimary: bool("is_primary").notNull().default(false),
    connectedAt: ts("connected_at"),
    /** When the account's last 30 days of failed payments and disputes had all been read (webhooks/missed-events.server.ts readHistory). NULL while some are still to come. */
    historyReadAt: ts("history_read_at"),
    // When the daily missed-event sweep last read this connection. The sweep reads the longest-waiting first, so its run
    // cap cannot leave the same connections unread every day.
    missedEventsSweptAt: ts("missed_events_swept_at"),
    disconnectedAt: ts("disconnected_at"),
    // Set by the disconnect and cleared once Stripe accepts the oauth.deauthorize; the daily stripe-catch-up cron retries one still set.
    deauthorizeFailedAt: ts("deauthorize_failed_at"),
    lastWebhookAt: ts("last_webhook_at"),
    webhookEndpointId: text("webhook_endpoint_id"),
    createdAt: ts("created_at").notNull(),
    senderName: text("sender_name"),
    // The merchant's own sending address and its domain, mailed through Amazon SES once the domain is verified
    // (app/lib/settings/sender-domain.server.ts). The selector and public key are the TXT record this claim asks the
    // merchant to publish. The private key is encrypted like the Stripe token, and is dropped once SES has verified
    // the domain with it.
    senderDomain: text("sender_domain"),
    senderAddress: text("sender_address"),
    senderDkimSelector: text("sender_dkim_selector"),
    senderDkimPublicKey: text("sender_dkim_public_key"),
    senderDkimPrivateKey: text("sender_dkim_private_key"),
    // "pending": the record has not been found. "proven": found, so the domain is this claim's, and SES is confirming it.
    // "lost": it was verified and the record has since gone. Only "verified" sends from the address.
    senderDomainStatus: text("sender_domain_status", {
      enum: ["pending", "proven", "verified", "lost"],
    }),
    senderDomainClaimedAt: ts("sender_domain_claimed_at"),
    replyToEmail: text("reply_to_email"),
    /** The merchant's own page for changing a card (settings/update-page.ts), which emails link to instead of /p/:token. */
    updatePageUrl: text("update_page_url"),
    brandVoice: text("brand_voice"),
    brandVoiceSoft: text("brand_voice_soft"),
    brandVoiceExpired: text("brand_voice_expired"),
    brandVoiceNetwork: text("brand_voice_network"),
    brandVoiceFraud: text("brand_voice_fraud"),
    // The merchant's own past emails, a JSON array of up to five strings
    // (app/lib/recovery/voice-samples.ts). NULL when there are none.
    brandVoiceSamples: text("brand_voice_samples"),
    // The connected Stripe account's own health, from its latest account.updated event (app/lib/stripe/account-health.ts). All NULL until the first one arrives, and NULL reads as healthy: Foxhound never guesses a problem it was not told about. health_updated_at is the EVENT's created time, so an older event delivered late never overwrites a newer state.
    chargesEnabled: bool("charges_enabled"),
    payoutsEnabled: bool("payouts_enabled"),
    disabledReason: text("disabled_reason"),
    pastDueCount: integer("past_due_count"),
    currentDeadline: ts("current_deadline"),
    healthUpdatedAt: ts("health_updated_at"),
  },
  (t) => [
    index("stripe_connections_account_idx").on(t.accountId),
    // ONE CONNECTED FOXHOUND ACCOUNT PER STRIPE ACCOUNT AND MODE. `resolveConnection` routes every connected webhook,
    // and so all money, by `stripe_user_id` and the event's mode, which is sound only if the mapping is one-to-one.
    // Disconnected rows are left out, so a disconnect never bans a reconnect. A test-mode install is its own
    // connection, so it never shares a ledger with the live one.
    uniqueIndex("stripe_connections_live_stripe_account_mode_uq")
      .on(t.stripeUserId, t.livemode)
      .where(sql`${t.disconnectedAt} is null`),
    // One live Stripe account to a Foxhound account (planLink's rule), held when two are linked at once.
    uniqueIndex("stripe_connections_live_account_uq")
      .on(t.accountId)
      .where(sql`${t.disconnectedAt} is null and ${t.livemode} = 1`),
    // One merchant per domain once its record is found, so none can send as a domain another holds. A pending claim
    // proves nothing and keeps nobody out.
    uniqueIndex("stripe_connections_sender_domain_uq")
      .on(t.senderDomain)
      .where(sql`${t.senderDomainStatus} <> 'pending'`),
  ],
);

export const apiKeys = sqliteTable(
  "api_keys",
  {
    id: id(),
    accountId: optionalAccountRef(),
    keyHash: text("key_hash").notNull(),
    label: text("label"),
    scope: text("scope").notNull(),
    /** The merchant MCP scopes this key holds: merchant.read, and merchant.write when the owner allowed changes. Null reads as merchant.read (keyScopes in app/lib/oauth/metadata.ts). */
    scopes: json<string[]>("scopes"),
    createdAt: ts("created_at").notNull(),
    lastUsedAt: ts("last_used_at"),
    revokedAt: ts("revoked_at"),
    /** Null for a key made in Settings, which lives until revoked. Set on the one-hour access token an OAuth grant issues; verifyMcpToken refuses the key once it has passed. */
    expiresAt: ts("expires_at"),
  },
  (t) => [
    index("api_keys_account_idx").on(t.accountId),
    // Every bearer-token request looks its key up by hash (auth/mcp-tokens.ts), and a hash must name one key, so the lookup can never pick between two.
    uniqueIndex("api_keys_key_hash_uq").on(t.keyHash),
  ],
);

/** A Stripe App link a signed-in person asked for on /stripe-app/installed, attached only when a call signed for that
 *  Stripe account confirms it (app/lib/stripe-app/link.server.ts). One claim per install and mode; a newer one
 *  replaces it. Not a tenant table: no account holds it until the confirm. */
export const stripeAppLinkClaims = sqliteTable(
  "stripe_app_link_claims",
  {
    id: id(),
    stripeUserId: text("stripe_user_id").notNull(),
    livemode: bool("livemode").notNull(),
    userId: text("user_id").notNull(),
    // The person's active Foxhound account when they asked, which a live install joins. Null when they had none.
    activeAccountId: text("active_account_id"),
    // The sign-in session that asked, which confirming moves to the linked account. Null for a claim made before this.
    sessionId: text("session_id"),
    // The install's sealed OAuth tokens (tokens.server.ts), which move to the connection on confirm.
    stripeToken: text("stripe_token").notNull(),
    // The SHA-256 of the code /stripe-app/authorize gave the person who asked, and the app's PKCE challenge. The
    // confirm must carry both, so the Stripe user who confirms is that person
    // (docs.stripe.com/stripe-apps/pkce-oauth-flow). Null until they approve.
    code: text("code"),
    codeChallenge: text("code_challenge"),
    // Confirms tried against the code. The claim is deleted at CLAIM_CODE_MAX_ATTEMPTS (claims.server.ts).
    codeAttempts: integer("code_attempts").notNull().default(0),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [uniqueIndex("stripe_app_link_claims_install_uq").on(t.stripeUserId, t.livemode)],
);

/** A Stripe App install that did not start on /connect, its sealed tokens held for the browser it arrived in until the
 *  person signed in there links it (app/lib/stripe-app/held-install.server.ts). */
export const stripeAppHeldInstalls = sqliteTable(
  "stripe_app_held_installs",
  {
    id: id(),
    // SHA-256 of the random secret in the browser's HttpOnly cookie: the row is that browser's and no one else's.
    browserKey: text("browser_key").notNull(),
    stripeUserId: text("stripe_user_id").notNull(),
    livemode: bool("livemode").notNull(),
    stripeToken: text("stripe_token").notNull(),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [uniqueIndex("stripe_app_held_installs_browser_uq").on(t.browserKey)],
);

/** Which Foxhound sign-in a Stripe Dashboard user is, recorded when they confirm a link, so the app can offer what only
 *  that person may do (an owner approving a dispute response). A Stripe user with no row gets only the reads. */
export const stripeAppUsers = sqliteTable(
  "stripe_app_users",
  {
    id: id(),
    accountId: accountRef(),
    stripeUserId: text("stripe_user_id").notNull(),
    stripeAccountId: text("stripe_account_id").notNull(),
    livemode: bool("livemode").notNull(),
    userId: text("user_id").notNull(),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("stripe_app_users_caller_uq").on(t.stripeUserId, t.stripeAccountId, t.livemode),
  ],
);
