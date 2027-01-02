import {
  OWN_DOMAIN_SENDING_OPEN,
  ONE_TIME_MAX_AGE_DAYS,
  RECOVERY_MAX_AGE_DAYS,
} from "~/lib/constants";
import { STRIPE_APP_LISTING_URL } from "~/lib/constants";
import { STRIPE_WRITES, STRIPE_WRITES_LIMITS } from "~/lib/marketing/trust-copy";
import {
  DISPUTE_FEE_PERCENT,
  RECOVERY_FEE_PERCENT,
  DISPUTE_FEE_CAP_LABEL,
} from "~/lib/billing/page";
import {
  AUDIT_LOOKBACK_DAYS,
  EXPIRING_CARD_DAYS_AHEAD,
  RECOVERY_SWITCH_LABEL,
  WINBACK_TOGGLE_LABEL,
  WINBACK_UNFLAGGED_STEP1_HOURS,
  EXPIRING_CARD_TOGGLE_LABEL,
  ONE_TIME_EMAILS_TOGGLE_LABEL,
  INVOICE_DAYS_UNTIL_DUE,
  RECOVERY_MATURITY_DAYS,
} from "~/lib/constants";
import { AUDIT_ACCESS_ASK, AUDIT_ACCESS_PROMISE } from "~/lib/marketing/audit-access";
import { WINBACK_METADATA_KEY } from "~/lib/recovery/winback-metadata";
import type { DocGuide } from "~/lib/marketing/docs-content";

/** Stripe's own switch, under Email notifications and customer management. */
const STRIPE_EXPIRING_CARD_SETTING = "Send emails about expiring cards";

export const PLATFORM_GUIDE: Omit<DocGuide, "datePublished"> = {
  slug: "platform",
  title: "Platform",
  description:
    "How to connect Stripe to Foxhound, choose your settings, add your team, and read your bill.",
  metaDescription:
    "How to connect Stripe to Foxhound, choose your recovery settings, add people to your team, and read your monthly bill.",
  heading: "Platform Setup",
  sections: [
    {
      heading: "Getting Started",
      body: [
        { kind: "h3", text: "How Foxhound Works" },
        "Foxhound watches your connected Stripe account for failed payments. Stripe sends a webhook within seconds of a failure. Foxhound reads the decline code and sorts the failure into a category. It then opens a recovery sequence.",
        {
          kind: "p",
          body: [
            "It recovers four kinds of payment. They are subscriptions and invoices that Stripe charges automatically, invoices your customers pay by hand, Checkout and Payment Link payments, and other one-time payments. The rest of this section describes the first kind. ",
            { link: "What Foxhound recovers", to: "/docs/recovery#what-foxhound-recovers" },
            " explains the other three.",
          ],
        },
        "A sequence starts with a retry where the decline can be retried. The customer sees no email before it. AI-written emails and any further retries follow over up to thirty days. The remaining steps are canceled when the payment comes back. A payment that does not come back by the end of the sequence is marked failed unrecovered. Foxhound tells you.",
        "You can step in on any payment from its page.",
        {
          kind: "note",
          body: "Foxhound starts after Stripe Smart Retries have finished. It does not interfere with Stripe recovery. A payment that Stripe brings back is recorded and never billed.",
        },
        { kind: "h3", text: "Connecting Your Stripe Account" },
        `Foxhound connects to your Stripe account through the Foxhound Stripe App. The app asks for read and write permissions. A retry of a failed invoice is a write. Foxhound reads invoices, subscriptions, payments, disputes, and customer data. It writes for these things and no others: ${STRIPE_WRITES}. It ${STRIPE_WRITES_LIMITS}.`,
        {
          kind: "steps",
          items: [
            [
              {
                link: "Install Foxhound from the Stripe App Marketplace",
                to: STRIPE_APP_LISTING_URL,
              },
              ", or ",
              { link: "open /connect", to: "/connect" },
              ", name the account and press ",
              { strong: "Connect Stripe" },
              ".",
            ],
            "Choose the Stripe account you want watched and approve the permissions Stripe lists.",
            "If you started on Stripe, it sends you to foxhoundapp.com. Sign in or create your login. Then press Link.",
            "Stripe opens Foxhound in your Dashboard. Press Confirm there and approve on foxhoundapp.com to link the two.",
            "Monitoring starts. Foxhound reads the last 30 days of failed payments and disputes.",
          ],
        },
        {
          kind: "tip",
          body: "One Foxhound login can hold several accounts. Each has its own Stripe connection, settings, dashboard, and invoices. Add another from the account switcher in the header. Use the same switcher to move between them. No page mixes two accounts together.",
        },
        { kind: "h3", text: "Disconnecting Stripe" },
        "You can disconnect at any time from your Stripe dashboard. You can also disconnect under Stripe connections in Foxhound Settings. You disconnect one Stripe account at a time. Disconnecting stops recovery work on that Stripe account immediately. Any other Stripe account you have connected keeps running. Disconnecting does not close your Foxhound account. It does not waive fees already earned on recoveries Foxhound made. Those fees are still invoiced. To stop everything, cancel the account under Danger zone in Settings and My account.",
        { kind: "h3", text: "Initial Setup" },
        "Set three things before your first failure. All three change what your customers read. Then turn recovery on.",
        { kind: "h3", text: "Turning Recovery On" },
        `Settings and Email holds the "${RECOVERY_SWITCH_LABEL}" switch. It starts off. While it is off, Foxhound records failed payments. It contacts no customer and charges no card. Each email and retry that comes due is marked "Skipped: customer emails and retries off" on the payment timeline. Turning the switch on later does not go back to them. A connection in Stripe test mode never emails anyone. It always retries, whatever the switch says. Only test cards can be charged there. Set the sender name and send yourself a test email first.`,
        `Below it sits "${ONE_TIME_EMAILS_TOGGLE_LABEL}". It is on by default. It covers the emails for Checkout and other one-time payments. "${RECOVERY_SWITCH_LABEL}" still gates all sending. Failed one-time payments still show in your dashboard when it is off.`,
        { kind: "h3", text: "Sender Name" },
        "Settings and Email holds the sender name. Your customers see it in the From line of every recovery email. Recovery email goes out under your account name until you set it. Send test email delivers a sample to your own address through the real sending path. The From line you see is the one your customers get.",
        { kind: "h3", text: "Reply-To Email" },
        "This is also in Settings and Email. Set the address your customers reach when they reply to a recovery email. Replies go to the address in the From line until you set one.",
        { kind: "h3", text: "Update Payment Page" },
        "This is also in Settings and Email. It is optional. Set the https address of your own page for changing a card. Emails about a failed subscription payment or an expiring card then link to your page. Clicks are still counted. Foxhound charges the new card for the failed payment once it is saved in Stripe as the default for the customer or the subscription. Emails about one-time payments and invoices paid by hand still link to the page for that payment.",
        { kind: "h3", text: "Brand Voice" },
        'Settings and Brand voice sets a different tone for each failure category. A category left on "Same as main voice" falls back to the main one.',
        {
          kind: "tip",
          body: "The industry, customer type, and monthly revenue fields under Settings and My account are optional. They go into the prompt for every recovery email when you fill them in. A message written for a B2B account reads differently from one written for a consumer store.",
        },
        { kind: "h3", text: "What Happens When Your First Payment Fails" },
        "Nothing is required of you. The sequence runs automatically. These steps are for a subscription or invoice that Stripe charges automatically.",
        {
          kind: "steps",
          items: [
            [
              "Stripe fires an ",
              { code: "invoice.payment_failed" },
              " webhook at Foxhound within seconds.",
            ],
            "Foxhound reads the decline code and sorts the failure into a category.",
            "Foxhound opens a recovery record and schedules its steps for that category.",
            "The payment appears on your dashboard under active sequences.",
            "A retry runs first where the category allows one. A payment that comes back that way never reaches your customer.",
            "The first email goes out at its scheduled time if the retry does not work. It is written for that customer and that decline.",
            "Every remaining step is canceled when the payment recovers. Foxhound emails you.",
          ],
        },
        {
          kind: "p",
          body: [
            "A failed Checkout or one-time payment arrives as a ",
            { code: "payment_intent.payment_failed" },
            " webhook. Foxhound also listens for ",
            { code: "payment_intent.succeeded" },
            " and ",
            { code: "payment_intent.canceled" },
            ". It stops when the customer pays or you cancel the payment. It emails three times and never retries. Foxhound needs no extra Stripe permission for this.",
          ],
        },
        {
          kind: "p",
          body: [
            "See ",
            { link: "the Recovery guide", to: "/docs/recovery" },
            " for how to manage payments and what each dashboard number means.",
          ],
        },
      ],
    },
    {
      heading: "Additional Features",
      body: [
        { kind: "h3", text: "Expiring Card Alerts" },
        `Foxhound checks your active subscriptions nightly. It emails a customer once when a card is within ${EXPIRING_CARD_DAYS_AHEAD} days of expiring. The email asks for a card update. It comes from your sender name. It links to the same hosted card-update page a recovery email uses.`,
        "It sends once per card and expiry month. A card that has already expired gets no alert. The payment has failed by then and the recovery sequence handles it.",
        {
          kind: "note",
          body: "The link in the alert opens a Foxhound page. It does not open the Stripe billing portal. The customer updates the card there. Foxhound sets it as the default payment method on the subscription. Foxhound also picks up a card changed in Stripe directly. A customer who fixes the card without the email gets no further alert.",
        },
        "This alert is never billed. It prevents a failure. No payment is recovered and no fee applies.",
        `Stripe can send its own expiring-card email too. A customer may get both. To turn off the Foxhound email, switch off "${EXPIRING_CARD_TOGGLE_LABEL}" in Settings and Email. To turn off the Stripe email, switch off "${STRIPE_EXPIRING_CARD_SETTING}" in your Stripe Dashboard. The Foxhound email is on unless you turn it off.`,
        { kind: "h3", text: "Win-Back Sequences" },
        `Foxhound starts a win-back sequence when a customer chooses to cancel a subscription. The sequence is three emails. The first goes out ${WINBACK_UNFLAGGED_STEP1_HOURS} hours after the cancellation. The second goes out at four days. The last goes out at fourteen days. Each email is written in your brand voice for its step. The first is warmer and the last is lighter. Each links to a page where that customer can restart the same plan through Stripe.`,
        "Win-back never offers something you may not deliver. It starts only when the Stripe record shows the customer chose to leave. That means the customer gave a cancellation reason or the subscription was left to run to the end of its period. It does not start when the subscription was ended at once with no reason from the customer. Your own system or someone in the Dashboard can end one that way. It does not start when the subscription was set to end from the start or on a fixed date. It does not start when the subscription ended over a failed payment or a dispute. It does not start when the price or product is archived. It does not start when the price was created for that one purchase. Foxhound checks again before each email and when the customer presses the button. It also stops if the last payment was refunded or the customer already has the plan again.",
        `To keep win-back away from one plan or one subscription, add the metadata ${WINBACK_METADATA_KEY} with the value off to the product, price, or subscription in Stripe. The new subscription carries the metadata and description of the old one. Your own system can tell what it is for.`,
        "It also does not start when a failed payment for that customer was resolved in the seven days before the cancellation. It stops as soon as the customer comes back.",
        {
          kind: "note",
          body: "A customer who comes back is matched to the sequence by the identifier Foxhound put on the checkout. Foxhound never matches on the customer alone. That would credit an ordinary renewal as a win-back.",
        },
        "A reactivation is not billed. Win-back brings back a customer who chose to leave. No failed payment is recovered and no fee applies.",
        `The switch is "${WINBACK_TOGGLE_LABEL}" in Settings and Email. It is on unless you turn it off. "${RECOVERY_SWITCH_LABEL}" still gates all sending. An email that comes due while either switch is off is skipped for good. The buttons in emails already sent stop working when win-back is off.`,
        { kind: "h3", text: "Weekly Digest" },
        "The weekly digest is a Monday morning summary of the previous seven days. It covers revenue recovered, recovery rate, payments failed and recovered, revenue still at risk, active sequences, emails sent, and win-back sequences running. It is off until you enable it on the notifications page. It goes to the same notification email. It arrives once a week, including in a quiet week.",
        { kind: "h3", text: "Slack Notifications" },
        "Foxhound posts to Slack when a recovery email goes out and when a retry brings a payment back. It posts to an incoming webhook that you paste on the notifications page.",
        {
          kind: "steps",
          items: [
            "Create an app for your workspace at api.slack.com/apps.",
            ["Turn on ", { strong: "Incoming Webhooks" }, " and add one to the channel you want."],
            "Copy the webhook URL.",
            "Paste it into the Slack webhook URL field under Settings and Notifications, switch on Slack notifications, and save.",
          ],
        },
        {
          kind: "note",
          body: "Foxhound accepts only a URL on the Slack webhook host. An address that points somewhere else is refused. A delivery that fails is reported to you.",
        },
        { kind: "h3", text: "Free Lost-Revenue Audit" },
        {
          kind: "p",
          body: [
            "The audit at ",
            { link: "/audit", to: "/audit" },
            ` needs no Foxhound account. It connects to Stripe and reads the last ${AUDIT_LOOKBACK_DAYS} days. It shows what is failing and which cards are about to expire. It shows where your disputes and recurring revenue stand.`,
          ],
        },
        `The audit uses its own connection. Your Foxhound Stripe connection is separate. ${AUDIT_ACCESS_ASK} ${AUDIT_ACCESS_PROMISE} You can share the link with colleagues. You can also use it to see what Foxhound would work on before you connect.`,
      ],
    },
    {
      heading: "Settings Reference",
      body: [
        "Settings has nine pages: Stripe connections, Email, Brand voice, Disputes, Audit, Notifications and alerts, Team, API keys, and My account.",
        { kind: "h3", text: "Email Settings" },
        "Found in Settings and Email.",
        {
          kind: "table",
          label: "Email settings",
          columns: ["Setting", "What it does"],
          rows: [
            [
              "Sender name",
              "The name your customers see in the From line of every recovery email. Recovery email goes out under your account name until you set it.",
            ],
            [
              "Reply-to email",
              "Where replies to recovery, win-back, and expiring-card emails go. Use your support inbox. Replies go to the address in the From line until you set one.",
            ],
            ...(OWN_DOMAIN_SENDING_OPEN
              ? [
                  [
                    "Sending address",
                    "An address at your own domain that recovery, win-back, and expiring-card emails go from. It needs one DNS record. Emails go from the Foxhound address until the record is found. They also do if the record later goes missing.",
                  ],
                ]
              : []),
            [
              "Update payment page",
              "Your own page for changing a card. Recovery and expiring-card emails link to it. Leave it empty to use the Foxhound page.",
            ],
            [
              RECOVERY_SWITCH_LABEL,
              `The master switch for recovery. It is off by default. No customer is emailed and no card is retried while it is off. The first time you turn it on, recovery starts for unpaid invoices that failed in the last ${RECOVERY_MAX_AGE_DAYS} days and one-time payments that failed in the last ${ONE_TIME_MAX_AGE_DAYS}. If you turn it off later, emails and retries that come due are skipped for good.`,
            ],
            [
              ONE_TIME_EMAILS_TOGGLE_LABEL,
              "Emails about failed Checkout and one-time payments. It is on by default. The master switch still gates it. Those failures are shown and not emailed when it is off.",
            ],
            [
              "Send test email",
              "Delivers a real recovery email to your own address through the sending path your customers get. You can read the From line and the copy before a real failure.",
            ],
          ],
        },
        {
          kind: "note",
          body: "Every account sends from the verified Foxhound address. It is not a setting.",
        },
        { kind: "h3", text: "Brand Voice" },
        "An email uses the voice set for its decline category. It uses the main voice when the category has none. It uses the Foxhound default when neither is set. The page holds a voice for each category: soft declines, expired cards, network declines, and fraud or hard declines.",
        {
          kind: "tip",
          body: "A fraud-flagged decline often reads better in a softer voice than an expired card does. The category fields let you set that.",
        },
        { kind: "h3", text: "Merchant Context" },
        "The industry, customer type, and monthly revenue you enter under Settings and My account go to the AI with every recovery email. The email leaves that context out when the fields are blank.",
        {
          kind: "table",
          label: "Merchant context fields",
          columns: ["Field", "What it does"],
          rows: [
            ["Industry", "What the business sells. The email is written for that kind of buyer."],
            [
              "Primary customer type",
              "Who the email is written to. Businesses and consumers get a different tone.",
            ],
            [
              "Monthly recurring revenue",
              "Roughly how big the business is. It changes how a payment of a given size reads.",
            ],
          ],
        },
        { kind: "h3", text: "Notifications" },
        "Foxhound emails the notification email set in Settings and Notifications. The field starts with the address you sign in with. Nothing is sent until you save the page with an address in it. Each notification has its own switch on the same page.",
        {
          kind: "list",
          items: [
            [
              { strong: "Payment recovered." },
              " Emailed when a payment in a sequence comes back. It gives the amount, the customer, and the decline. It is on unless you switch it off.",
            ],
            [
              { strong: "Sequence complete." },
              " Emailed when a sequence ends and the payment has not come back. You can then chase it or write it off. It is on unless you switch it off.",
            ],
            [
              { strong: "Slack." },
              " Posts when a recovery email goes out and when a retry recovers a payment. It is off until you switch it on.",
            ],
            [
              { strong: "Weekly digest." },
              " A Monday morning summary of the previous seven days. It is off until you switch it on.",
            ],
            [
              { strong: "Monthly audit report." },
              " One email on the 1st. It carries a fresh audit of your Stripe account and what Foxhound recovered for you. Switch it on under Settings and Audit.",
            ],
          ],
        },
        "Foxhound sends one email per recovery. A repeated webhook from Stripe does not produce a second email. A payment that recovers gets the recovery email and never the sequence-complete email.",
        {
          kind: "note",
          body: "Win-back and expiring-card emails go to your customers. Their switches are in Settings and Email.",
        },
        { kind: "h3", text: "Alerts" },
        "The Alerts section of Settings and Notifications sets a threshold on any of eleven metrics: recovery rate, MRR at risk, active sequences, emails sent in the last 7 days, open disputes, disputes due in 48 hours, dispute amount at stake, high-risk customers, MRR at risk from Intelligence, audit revenue leaking, and the change in leaking since the prior audit. Choose whether the alert fires below or above your number. Choose email or Slack.",
        "Foxhound checks your alerts after each recovery run. Every breach is recorded under Recent triggers on that page. Each alert is sent no more than once a day. Email goes to your notification address. Slack goes to the webhook on the notifications page.",
        { kind: "h3", text: "API Keys" },
        "Settings and API keys issues credentials for external AI agents. A key is shown once when you generate it. Foxhound stores only its hash and cannot show the key again. Name each key so you can tell them apart. Revoke any key from the same page. A revoked key stops working immediately.",
        { kind: "h3", text: "Connecting an Agent", id: "connecting-an-agent" },
        {
          kind: "p",
          body: [
            "Point an MCP client at ",
            { mono: "https://foxhoundapp.com/mcp" },
            " and give it the key as a bearer token. The endpoint speaks the Model Context Protocol over HTTP. A key reads only the account that issued it.",
          ],
        },
        "Claude and other apps that sign in for you need no key. Add the same address as a custom connector, sign in to Foxhound, and approve it. It can only read unless the account owner also allows changes.",
        { kind: "h3", text: "Questions to Try" },
        {
          kind: "steps",
          items: [
            "Which failed payments are still being recovered, and how much is at stake?",
            "Which disputes are open, and when is each response due?",
            "How much has Foxhound recovered, and what is the recovery rate?",
            "Turn on the expiring-card emails.",
          ],
        },
        "The last one needs Allow changes. Foxhound changes nothing on the first request. It sends back what would change, for the app to show you before it asks again.",
        { kind: "h3", text: "If the Connection Has a Problem" },
        "Only the account owner can approve an app. If an app can read but not change a setting, revoke it under Settings and API keys, connect it again, and select Allow changes. If the answers are empty, check that Stripe is connected under Settings, Stripe connections, and that the approval screen showed the right account.",
        "Most of the tools read. An agent can list your audit runs and open one. It can read your recovery queue, disputes, billing ledger, invoices, recurring-revenue overview, churn, customers, and alerts. It can see which Stripe accounts are connected. It can read the brand voice and the merchant context before changing either.",
        "Two tools write. They change settings only. The settings are the audit lookback and monthly report, the win-back and expiring-card switches, the notification switches, the sender name and brand voice on a connected Stripe account, the industry and customer type, and your alerts. An agent can create, switch off, and delete alerts. Each tool runs the same validation as the settings page. An agent is refused for the same reasons you would be and reads the same message. A field left out of the brand voice or the business context stays as it is. Only an empty value clears one. The notification switches are replaced as a whole. An agent sends all of them. The notification email and the Slack webhook are changed only by you, signed in.",
        {
          kind: "note",
          body: "Every change an agent makes is recorded with the key, the tool, and the fields it touched. The record keeps field names and never the values.",
        },
        "No tool submits dispute evidence, cancels an account, disconnects Stripe, issues another key, or moves money. Those tools do not exist.",
        {
          kind: "note",
          body: "Customer names are never sent through the endpoint. Email addresses are masked to the first character and the domain. An agent can recognize a customer you already know and cannot write to one. The Stripe customer id comes through whole for follow-up questions.",
        },
        { kind: "h3", text: "Team" },
        "Invite teammates from Settings and Team. The page lists everyone on the account as Owner or Member. An invite that nobody has accepted yet is marked Pending.",
        { kind: "h3", text: "Inviting a Team Member" },
        {
          kind: "steps",
          items: [
            [
              "Enter their email address under Settings and Team and click ",
              { strong: "Send invite" },
              ". Only the account owner sees the invite form.",
            ],
            "Foxhound shows you the invite link. Send it yourself. Foxhound does not email it. It stays valid for seven days.",
            "Someone who already has a Foxhound account joins on opening the link. Anyone else signs up first and then joins.",
          ],
        },
        {
          kind: "note",
          body: "An invite belongs to the address it was sent to. It is refused when you open it signed in as someone else. An invite to an account you are already on takes you to that account.",
        },
        { kind: "h3", text: "Removing a Team Member" },
        "Click Remove member next to a member and confirm. Only the owner can remove a member. Access ends immediately. The owner cannot be removed.",
        { kind: "h3", text: "Roles" },
        "Each person on an account is its Owner or a Member. The owner invites and removes members. Only the owner connects or disconnects Stripe, puts the card on file for billing, creates or revokes API keys, turns dispute auto-submit on or off, accepts a dispute, and cancels the account. Every other setting is open to every member.",
        { kind: "h3", text: "Billing and Subscription" },
        `Each monthly run bills the matured recoveries of the prior month at ${RECOVERY_FEE_PERCENT}%. A recovery matures once it has held for ${RECOVERY_MATURITY_DAYS} days. A payment that Stripe recovers is never billed. A dispute is billed at ${DISPUTE_FEE_PERCENT}% only when you win. That fee is capped at ${DISPUTE_FEE_CAP_LABEL} per dispute. Intelligence and the audit are always free.`,
        "You put a payment method on file once under Billing. Invoices and the full evidence ledger are there at any time.",
        `With no payment method on file, Stripe emails you each invoice. It is due in ${INVOICE_DAYS_UNTIL_DUE} days. While an invoice is overdue, Foxhound starts no new recoveries, win-back emails, or dispute work. Recoveries already running finish. Failed subscription payments and disputes that arrive meanwhile are kept, and work on them starts when the invoice is paid.`,
        { kind: "h3", text: "Cancellation" },
        "Cancel account is under Danger zone in Settings and My account. Only the owner sees it. It disconnects every Stripe connection on the account. No further sequence runs. Recoveries Foxhound already made are still invoiced. Your billing history and its evidence stay intact.",
        { kind: "h3", text: "Account Deletion" },
        "Delete account is also under Danger zone in Settings and My account. It permanently deletes your login and your personal data. It removes you from every account you belong to. Each account you own is cleared too. Customer names and emails are removed and every active recovery sequence is canceled. Foxhound keeps the amounts, dates, and Stripe ids of the payments it recovered. Its fees are billed on them. Deletion cannot be undone.",
      ],
    },
  ],
};
