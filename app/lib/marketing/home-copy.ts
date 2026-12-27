import {
  DISPUTE_FEE_PERCENT,
  RECOVERY_FEE_PERCENT,
  DISPUTE_FEE_CAP_LABEL,
} from "~/lib/billing/page";
import { RECOVERY_MATURITY_DAYS, STRIPE_APP_LISTING_URL } from "~/lib/constants";

// The home page's copy, shared by tests and JSON-LD. Product facts are read from the engine, never typed, and no
// sentence may claim more than the engine does.

export const RECOVERY_FEE = `${RECOVERY_FEE_PERCENT}%`;
export const DISPUTE_FEE = `${DISPUTE_FEE_PERCENT}%`;
const MATURITY_DAYS = RECOVERY_MATURITY_DAYS;

export const HOME_TITLE = "Foxhound: Recover Failed Stripe Payments and Chargebacks";

/** Dispute evidence is drafted and the merchant signs it; nothing is billed until a recovery has matured. */
export const HOME_META_DESCRIPTION = `Foxhound is a Stripe app that recovers failed payments and drafts chargeback evidence. You pay ${RECOVERY_FEE} of what it recovers, after ${MATURITY_DAYS} days.`;

export const DISPUTE_FEE_CAP = DISPUTE_FEE_CAP_LABEL;

export const BILLING_FAQ_QUESTION = "How Does Billing Work?";

export interface HomeFaq {
  question: string;
  answer: string;
}

/** The billing answer is drawn linked in the route (BILLING_FAQ_PARTS); this plain text is the same sentence. */
export const FAQS: HomeFaq[] = [
  {
    question: "Does Foxhound Change My Stripe Billing Settings?",
    answer:
      "No. Foxhound retries failed invoices. It changes nothing in your Stripe Billing settings. The security page lists every write it makes.",
  },
  {
    question: "Which Failed Payments Does It Work On?",
    answer:
      "Four kinds: subscriptions and invoices Stripe charges automatically, invoices your customer pays by hand, Checkout and Payment Link payments, and other one-time payments. For a one-time payment Foxhound emails the customer a link to finish paying. It sends that at most three times. It never retries the card. The fee is the same for all four.",
  },
  {
    question: "What Counts as a Recovery?",
    answer:
      "A payment counts when the work Foxhound did came before it: a retry it scheduled went through, the customer clicked or otherwise acted on an email, or the customer updated their card on a Foxhound page. An email that was only opened does not count. A payment Stripe recovers on its own is shown to you and never billed. So is one the customer makes on their own.",
  },
  {
    question: BILLING_FAQ_QUESTION,
    answer: `Recovery is ${RECOVERY_FEE} of each recovery you have held for ${MATURITY_DAYS} or more days. Foxhound bills once a month. Disputes are ${DISPUTE_FEE} of wins only, capped at ${DISPUTE_FEE_CAP_LABEL} per dispute. Intelligence and Audit are always free. You owe nothing for sequences that do not recover.`,
  },
  // Until a reply-to is saved, a reply goes to the From line (email/send.ts), as /docs/platform says.
  {
    question: "What If a Customer Replies to an Email?",
    answer:
      "The reply goes to the reply-to address you set in Settings under Email. Use an inbox somebody reads. A customer who replies is often trying to fix their payment. Until you set one, replies go to the address in the From line.",
  },
  {
    question: "Can I Read an Email Before It Goes Out?",
    answer:
      "No. Foxhound writes each email when it is time to send it. It works from the customer, the decline, and your brand voice. Your dashboard keeps every email that went out and its clicks. You set the brand voice once or per decline type.",
  },
  {
    question: "Can I Pause or Cancel?",
    answer: `Yes. Disconnect Stripe on your settings page and every active sequence stops at once. There is no contract and no minimum. You are billed only for recoveries that already happened and that you have held for ${MATURITY_DAYS} days.`,
  },
];

/** Joined, this is that FAQ's answer. */
export const BILLING_FAQ_PARTS: (string | { to: string; label: string })[] = [
  { to: "/product/recovery", label: "Recovery" },
  ` is ${RECOVERY_FEE} of each recovery you have held for ${MATURITY_DAYS} or more days. Foxhound bills once a month. `,
  { to: "/product/disputes", label: "Disputes" },
  ` are ${DISPUTE_FEE} of wins only, capped at ${DISPUTE_FEE_CAP_LABEL} per dispute. `,
  { to: "/product/intelligence", label: "Intelligence" },
  " and ",
  { to: "/audit", label: "Audit" },
  " are always free. You owe nothing for sequences that do not recover.",
];

/** Each fact is stated in full elsewhere on the site. */
export const HERO_FACTS: { text: string; to?: string }[] = [
  { text: "On the Stripe App Marketplace", to: STRIPE_APP_LISTING_URL },
  { text: "No monthly fee", to: "/pricing" },
  { text: "Cancel any time" },
  { text: "Card numbers stay on Stripe", to: "/security#card-data" },
  { text: "AES-256 encryption", to: "/security#encryption" },
  { text: "Based in Texas, US", to: "/about" },
];
