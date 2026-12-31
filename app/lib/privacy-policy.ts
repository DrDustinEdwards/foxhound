import { privacyPolicy } from "@drdustinedwards/site-helpers/privacy";
import { BUSINESS_ADDRESS } from "@dustinedwards/site-runtime/business";
import {
  RETENTION_ACCOUNT_EVENTS_DAYS,
  RETENTION_AI_CALLS_DAYS,
  RETENTION_DISPUTE_FILES_DAYS,
  RETENTION_EMAIL_SENDS_DAYS,
  RETENTION_ENGAGEMENT_DAYS,
  RETENTION_MCP_CALLS_DAYS,
  RETENTION_PAGE_404_DAILY_DAYS,
  RETENTION_WEBHOOK_EVENTS_DAYS,
  SUPPORT_EMAIL,
} from "~/lib/constants";
import { LEGAL_NAME } from "~/lib/seo/jsonld";
import { SUBPROCESSORS, STRIPE_WRITES, STRIPE_WRITES_LIMITS } from "~/lib/marketing/trust-copy";
import { VIA_COOKIE } from "~/lib/signup-source";
import { THEME_COOKIE } from "~/lib/theme";
import stripeApp from "../../stripe-app/stripe-app.json";

// Stripe requires the privacy page to cover the Stripe App (docs.stripe.com/stripe-apps/publish-app); the app's
// permissions are read from its manifest so they cannot drift.

export const policy = privacyPolicy({
  site: "Foxhound",
  host: "foxhoundapp.com",
  email: SUPPORT_EMAIL,
  updated: "2026-12-31",
  operator: LEGAL_NAME,
  address: BUSINESS_ADDRESS,
  // cloudflare.config.ts: logs on every request, traces one in ten.
  traces: 1 / 10,
  analytics: { except: "the pages you see after you sign in" },
  missingPages: { days: RETENTION_PAGE_404_DAILY_DAYS },
  features: [
    {
      id: "account",
      title: "Your Account",
      blocks: [
        "Foxhound is for businesses. An account holds your name, email address, and business name, a passkey if you add one (Foxhound keeps only its public key), and your contact preferences. If you sign in with Google, it tells Foxhound your name and email address.",
        "When you sign in, Foxhound keeps the city, region, and country Cloudflare places the request in, for the session list in your account settings. It does not collect a precise location.",
        "You are 18 or older to use Foxhound. If Foxhound learns it holds information from someone younger, it deactivates the account and deletes the information.",
      ],
    },
    {
      id: "stripe-data",
      title: "Your Stripe Data",
      blocks: [
        "When you connect a Stripe account, Foxhound receives the data it needs to run for you: your customers’ names and email addresses, their subscriptions, invoices, and payments, failed payments with the reasons Stripe gives, and disputes with what Stripe holds on the disputed charge, such as a billing address and the customer’s IP address at purchase.",
        "From that billing history and from email opens, fixed rules (not AI) work out a health score from 0 to 100 for each customer, a risk band, and a recommended next step for you.",
        "Foxhound handles your customers’ information on your behalf and on your instructions. If you are a customer of a business that uses Foxhound, that business’s own privacy notice explains how it uses your information.",
        "You enter your card number and security code on Stripe. For a card Foxhound watches for you, it keeps the brand, the last four digits, and the expiry month and year, and never the full number or the security code.",
        `The Stripe connection can read and write, because retrying a failed invoice is a write. Foxhound uses the write half for these things and no others: ${STRIPE_WRITES}. It ${STRIPE_WRITES_LIMITS}.`,
      ],
    },
    {
      id: "stripe-app",
      title: "The Foxhound Stripe App",
      blocks: [
        "The Foxhound Stripe App is how you connect Stripe to Foxhound. Its views show Foxhound’s recovery and dispute information beside your payments, invoices, and customers. This page covers the app as well as the website. When you install it, Stripe asks you to grant these permissions, and the app uses each one only for the purpose shown:",
        stripeApp.permissions.map(({ permission, purpose }) => `${purpose} (\`${permission}\`)`),
        "For the app itself Foxhound stores the access and refresh tokens Stripe issues for the install, encrypted; the Stripe account ID, its name, and whether the install is live or test; and, for each person who links the app to a Foxhound account, their Stripe user ID and the Foxhound account it is linked to. Every request the app sends is signed by Stripe and carries your Stripe user ID, the Stripe account ID, and the mode. When you open a view it also sends the ID of the payment, invoice, or dispute you are looking at.",
        "The app uses no cookies and keeps nothing in your browser. It acts only on the Stripe account that installed it, and never shows one business’s information to another. When you uninstall the app or disconnect Stripe in Foxhound, the access ends and Foxhound stops reading the account.",
      ],
    },
    {
      id: "evidence-extension",
      title: "The Foxhound Browser Extension",
      blocks: [
        "The Foxhound extension for Chrome, Edge, and Firefox takes a picture of the page you are on when you click its icon or press its shortcut. It reads no other page. The picture shows what is on that page, which can include an email or a chat with a customer.",
        "It keeps the picture until you remove it, and saving replaces it with the version you cropped and covered. It also keeps the page title, the page address without the part after a question mark or a number sign, the time, and your note. For a dispute you open from Foxhound, it keeps the customer name, amount, reason, and deadline. For a dispute you add yourself, it keeps the reason, the name, the date, and the cover letter you type.",
        "All of this stays in your browser on your computer. Foxhound receives a file only when you add it to a dispute. The extension keeps that file until Foxhound has it. From then on it is dispute evidence, and this page says how long Foxhound keeps it.",
        "“Remove” deletes a picture from your computer, even after Foxhound has the file. “Remove dispute” deletes a dispute with its pictures and files from your computer. Neither one removes a file from Foxhound. Removing the extension deletes everything it kept.",
        "The extension uses no cookies, no analytics, and no AI. Foxhound does not sell what it holds or use it for credit decisions.",
      ],
    },
    {
      id: "email",
      title: "Emails Foxhound Sends for You",
      blocks: [
        "Foxhound sends recovery and win-back emails to your customers on your behalf, from Cloudflare’s email service, or through Amazon SES if you set up your own sending address. When someone opens one or clicks a link in it, Foxhound records the open or the click through its own link and image, not through a third-party tracking service.",
      ],
    },
    {
      id: "connected-apps",
      title: "Apps You Connect",
      blocks: [
        "When you connect an AI app such as Claude to Foxhound, or give it an API key, the app receives what it asks for from that account: payments, disputes, invoices, settings, and reports. Foxhound leaves out your customers’ names and your payment notes, and masks your customers’ email addresses. What the app does with it is covered by its maker’s own privacy policy. You can revoke it under Settings and API keys.",
        "When you connect another tool under Settings and Integrations, such as a webhook, Zapier, Slack, or your helpdesk, Foxhound sends it what you chose: payments, disputes, and expiring cards, with your customers’ names and email addresses. It stops when you remove the connection.",
      ],
    },
    {
      id: "ai",
      title: "AI Features",
      blocks: [
        "Anthropic’s Claude drafts recovery and win-back emails in your brand voice, drafts dispute evidence, and summarizes audit results, so the text it works from, which can include your customers’ names and payment details, goes to Anthropic. AI-drafted evidence goes to Stripe only when someone on your team approves it, or when you have turned on auto-submit, which is off by default and records who turned it on and when. AI does not build advertising profiles.",
      ],
    },
  ],
  storage: [
    {
      name: THEME_COOKIE,
      kind: "cookie",
      does: "your light or dark choice",
      lasts: "a year",
    },
    {
      name: VIA_COOKIE,
      kind: "cookie",
      does: "which integration or listing brought you here, saved with your account if you sign up. If you ask for a sign-in email, it is also held under a scrambled form of your address until you sign up, or for up to two days",
      lasts: "30 days",
    },
    {
      name: ["__Secure-better-auth.session_token", "__Secure-better-auth.device"],
      kind: "cookie",
      does: "your sign-in, and the device it was made on; set only when you sign in",
      lasts: "30 days for the session and up to 400 days for the device",
    },
  ],
  recipients: SUBPROCESSORS.filter(
    ({ name }) => !["Cloudflare", "Sentry", "Amazon Web Services"].includes(name),
  ).map(({ name }) => ({
    name,
    does:
      name === "Anthropic"
        ? "writes the AI drafts from what the AI section above lists"
        : name === "Stripe"
          ? "holds your payments and sends Foxhound the Stripe data above"
          : "signs you in if you choose it, and tells Foxhound your name and email address",
    ...(name === "Anthropic" ? { policy: "https://www.anthropic.com/legal/privacy" } : {}),
    ...(name === "Stripe" ? { policy: "https://stripe.com/privacy" } : {}),
  })),
  retention: [
    `The log of email opens and clicks: ${RETENTION_ENGAGEMENT_DAYS} days. When each recovery email was opened and clicked, and how many times, stays with the record of its payment. Records of the emails Foxhound sent: ${RETENTION_EMAIL_SENDS_DAYS} days. Stripe event logs: ${RETENTION_WEBHOOK_EVENTS_DAYS} days. Records of AI calls: ${RETENTION_AI_CALLS_DAYS} days. Records of events sent to tools you connect: ${RETENTION_ACCOUNT_EVENTS_DAYS} days. Records of what tools you connect asked Foxhound for: ${RETENTION_MCP_CALLS_DAYS} days, or until you delete your account.`,
    `Files you upload as dispute evidence: ${RETENTION_DISPUTE_FILES_DAYS} days after the dispute closes, or when you delete your account. Stripe keeps its own copy of what it was sent.`,
    `Your customer’s details on a dispute: ${RETENTION_DISPUTE_FILES_DAYS} days after the dispute closes, or when you delete your account. These are the name, email address, billing address, IP address, card check results, payment and subscription history, shipping details, and written evidence. Foxhound keeps the outcome, amounts, dates, and Stripe IDs.`,
    "Your account information: while the account is open. When you delete it, Foxhound deletes your login and personal data and, for each account you own, your customers’ names and email addresses. It keeps the amounts, dates, and Stripe IDs of the payments it recovered and the disputes it billed, and when the emails for those payments were sent, opened, and clicked, because its fees are billed on them.",
  ],
  choices: [
    "You can review, change, or delete your account in your account settings. You can unsubscribe from Foxhound’s own marketing emails with the link in them.",
  ],
});
