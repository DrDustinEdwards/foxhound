import {
  DISPUTE_FEE_PERCENT,
  RECOVERY_FEE_PERCENT,
  DISPUTE_FEE_CAP_LABEL,
} from "~/lib/billing/page";
import { RECOVERY_MATURITY_DAYS } from "~/lib/constants";
import { RECOVERY_SEQUENCE_DAYS } from "~/lib/marketing/decline-categories";

// The home page's copy, out of the route so tests and the JSON-LD read one source. Every product fact is read from the
// engine, never typed: the fee, the cap, the price, the maturity window, the sequence length. Where a sentence would claim more than the engine does, the fix is beside the string (read and write
// scope, review-and-sign disputes, baseline free, 30-day maturity, attribution language).

export const RECOVERY_FEE = `${RECOVERY_FEE_PERCENT}%`;
const DISPUTE_FEE = `${DISPUTE_FEE_PERCENT}%`;
export const MATURITY_DAYS = RECOVERY_MATURITY_DAYS;
export const SEQUENCE_DAYS = RECOVERY_SEQUENCE_DAYS;

export const HOME_TITLE = "Foxhound: Recover failed Stripe payments and chargebacks";

/** Dispute evidence is drafted and the merchant signs it; nothing is billed until a recovery has matured. */
export const HOME_META_DESCRIPTION = `Foxhound is a Stripe app that recovers failed payments and drafts the evidence for your chargebacks. You pay ${RECOVERY_FEE} of what it recovers, after ${MATURITY_DAYS} days.`;

export const HERO_LEAD =
  "Foxhound is a Stripe app. It wins back the failed payments that Stripe does not recover, and drafts the evidence for your disputes.";

/** Where the app appears in the Stripe Dashboard and what each panel shows: the four dashboard views in
 *  stripe-app/stripe-app.json and their components (Summary, RecoveryLine, DisputeReview). */
export const INSIDE_STRIPE: { place: string; shows: string }[] = [
  {
    place: "Home",
    shows: "Recovered this month, your recovery rate, what is at risk now, and your open disputes.",
  },
  { place: "Invoice", shows: "What Foxhound is doing to recover that invoice." },
  { place: "Customer", shows: "That customer's failed payments and disputes, newest first." },
  {
    place: "Payment",
    shows:
      "The failed payment and any dispute on it. Review the drafted response there and submit it to Stripe.",
  },
];

export const BILLING_FAQ_QUESTION = "How does billing work exactly?";

export interface HomeFaq {
  question: string;
  answer: string;
}

/** The FAQs. The billing answer is drawn with the four product links in the route (BILLING_FAQ_QUESTION); this plain text
 *  is the same sentence. */
export const FAQS: HomeFaq[] = [
  {
    question: "Does Foxhound touch my Stripe billing configuration?",
    answer:
      "No. Foxhound needs write access to retry a failed invoice, and it leaves your Stripe Billing settings as they are. The security page lists every write it makes.",
  },
  // Replies go to the merchant's own address through the reply-to setting (app/lib/email/send.ts); until one is saved a reply
  // goes to the From line, as /docs/platform says.
  {
    question: "Which failed payments does Foxhound recover?",
    answer:
      "Four kinds: subscriptions and invoices Stripe charges automatically, invoices your customer pays by hand, Checkout and Payment Link payments, and other one-time payments. For one-time payments Foxhound emails the customer a link to finish paying, three times at most, and never retries a card. The fee works the same for all four.",
  },
  {
    question: "What happens if a customer replies to a recovery email?",
    answer:
      "It goes to the reply-to address you set in Settings, under Email, so a customer who answers reaches your own inbox, not a no-reply address. Use an inbox somebody reads, because a customer who replies is often trying to fix their payment. Until you set one, replies go to the address in the From line.",
  },
  {
    question: "What counts as a recovery Foxhound can bill for?",
    answer:
      "Only recoveries where a Foxhound action provably preceded payment: a scheduled retry succeeded, a dunning email was clicked or otherwise engaged (not just opened), or a card was updated through a Foxhound page. Anything Stripe recovers on its own is recorded and shown to you as free, never billed. This holds for every kind of failed payment Foxhound recovers, and a customer who pays on their own is free.",
  },
  {
    question: BILLING_FAQ_QUESTION,
    answer: `Recovery is ${RECOVERY_FEE} of the prior month's matured recoveries, meaning recoveries you've held for ${MATURITY_DAYS} or more days, billed in each monthly run. Disputes are ${DISPUTE_FEE} of wins only, capped at ${DISPUTE_FEE_CAP_LABEL} per dispute. Intelligence and Audit are always free. You owe nothing for sequences that do not recover.`,
  },
  {
    question: "Can I see what the emails look like before they send?",
    answer:
      "Each email is written at send time from the customer, the decline and your brand voice, so there is no draft sitting there to preview. Every email that goes out is visible in your dashboard afterwards, with click tracking. You set the brand voice that shapes all of them, in one place or per decline category.",
  },
  {
    question: "Can I cancel or pause anytime?",
    answer:
      "Yes. Disconnect Stripe from your settings page and all active sequences stop immediately. No contracts, no minimum commitments. You are billed only for recoveries that already happened and have matured.",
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
