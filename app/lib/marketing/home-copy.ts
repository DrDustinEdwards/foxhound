import {
  DISPUTE_FEE_PERCENT,
  RECOVERY_FEE_PERCENT,
  DISPUTE_FEE_CAP_LABEL,
} from "~/lib/billing/page";
import { RECOVERY_MATURITY_DAYS } from "~/lib/constants";

// The home page's copy, out of the route so tests and the JSON-LD read one source. Every product fact is read from the
// engine, never typed: the fee, the cap, the price, the maturity window, the sequence length. Where a sentence would claim more than the engine does, the fix is beside the string (read and write
// scope, review-and-sign disputes, baseline free, 30-day maturity, attribution language).

export const RECOVERY_FEE = `${RECOVERY_FEE_PERCENT}%`;
export const DISPUTE_FEE = `${DISPUTE_FEE_PERCENT}%`;
export const MATURITY_DAYS = RECOVERY_MATURITY_DAYS;

export const HOME_TITLE = "Foxhound: Recover failed Stripe payments and chargebacks";

/** Dispute evidence is drafted and the merchant signs it; nothing is billed until a recovery has matured. */
export const HOME_META_DESCRIPTION = `Foxhound is a Stripe app that recovers failed payments and drafts chargeback evidence. You pay ${RECOVERY_FEE} of what it recovers, after ${MATURITY_DAYS} days.`;

export const DISPUTE_FEE_CAP = DISPUTE_FEE_CAP_LABEL;

/** Where the app appears in the Stripe Dashboard and what each panel shows: the four dashboard views in
 *  stripe-app/stripe-app.json and their components (Summary, RecoveryLine, DisputeReview). */
export const BILLING_FAQ_QUESTION = "How does billing work?";

export interface HomeFaq {
  question: string;
  answer: string;
}

/** The FAQs. The billing answer is drawn with the four product links in the route (BILLING_FAQ_QUESTION); this plain text
 *  is the same sentence. */
export const FAQS: HomeFaq[] = [
  {
    question: "Does Foxhound change my Stripe Billing settings?",
    answer:
      "No. Foxhound retries failed invoices. It changes nothing in your Stripe Billing settings. The security page lists every write it makes.",
  },
  {
    question: "Which failed payments does it work on?",
    answer:
      "Four kinds: subscriptions and invoices Stripe charges automatically, invoices your customer pays by hand, Checkout and Payment Link payments, and other one-time payments. For a one-time payment Foxhound emails the customer a link to finish paying. It sends that at most three times. It never retries the card. The fee is the same for all four.",
  },
  {
    question: "What counts as a recovery?",
    answer:
      "A payment counts when Foxhound's work came before it: a retry it scheduled went through, the customer clicked or otherwise acted on an email, or the customer updated their card on a Foxhound page. An email that was only opened does not count. A payment Stripe recovers on its own is shown to you and never billed. So is one the customer makes on their own.",
  },
  {
    question: BILLING_FAQ_QUESTION,
    answer: `Recovery is ${RECOVERY_FEE} of the prior month's matured recoveries, meaning recoveries you've held for ${MATURITY_DAYS} or more days, billed in each monthly run. Disputes are ${DISPUTE_FEE} of wins only, capped at ${DISPUTE_FEE_CAP_LABEL} per dispute. Intelligence and Audit are always free. You owe nothing for sequences that do not recover.`,
  },
  // Replies go to the merchant's own address through the reply-to setting (app/lib/email/send.ts); until one is saved a reply
  // goes to the From line, as /docs/platform says.
  {
    question: "What if a customer replies to an email?",
    answer:
      "The reply goes to the reply-to address you set in Settings under Email. Use an inbox somebody reads. A customer who replies is often trying to fix their payment. Until you set one, replies go to the address in the From line.",
  },
  {
    question: "Can I read an email before it goes out?",
    answer:
      "No. Foxhound writes each email when it is time to send it. It works from the customer, the decline, and your brand voice. Your dashboard keeps every email that went out and its clicks. You set the brand voice once or per decline type.",
  },
  {
    question: "Can I pause or cancel?",
    answer: `Yes. Disconnect Stripe on your settings page and every active sequence stops at once. There is no contract and no minimum. You are billed only for recoveries that already happened and that you have held for ${MATURITY_DAYS} days.`,
  },
];

/** The billing answer in its linked form: text runs and the four product links. Joined, it is that FAQ's answer. */
export const BILLING_FAQ_PARTS: (string | { to: string; label: string })[] = [
  { to: "/product/recovery", label: "Recovery" },
  ` is ${RECOVERY_FEE} of the prior month's matured recoveries, meaning recoveries you've held for ${MATURITY_DAYS} or more days, billed in each monthly run. `,
  { to: "/product/disputes", label: "Disputes" },
  ` are ${DISPUTE_FEE} of wins only, capped at ${DISPUTE_FEE_CAP_LABEL} per dispute. `,
  { to: "/product/intelligence", label: "Intelligence" },
  " and ",
  { to: "/product/audit", label: "Audit" },
  " are always free. You owe nothing for sequences that do not recover.",
];

/** The facts under the hero. Each is stated in full elsewhere: the fee and cancelling under Questions, card data,
 *  encryption, and Cloudflare on /security, Texas on /about. */
export const HERO_FACTS: { text: string; to?: string }[] = [
  { text: "No monthly fee", to: "/pricing" },
  { text: "Cancel any time" },
  { text: "No card numbers stored", to: "/security#card-data" },
  { text: "AES-256 encryption", to: "/security#encryption" },
  { text: "Runs on Cloudflare", to: "/security" },
  { text: "Based in Texas, US", to: "/about" },
];
