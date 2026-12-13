// The four public tools: footer, /tools, sitemap, and the page titles. Decline code search lives
// on the existing /decline-codes index. The other three are their own pages.

export interface PublicTool {
  path: string;
  /** Document title, without the " - Foxhound" suffix. */
  title: string;
  /** Footer label. */
  nav: string;
  /** Card heading on /tools. */
  heading: string;
  description: string;
}

export const TOOLS_PATH = "/tools";

export const PUBLIC_TOOLS: PublicTool[] = [
  {
    path: "/tools/statement-descriptor",
    title: "Stripe Statement Descriptor Checker",
    nav: "Statement descriptor",
    heading: "Statement descriptor checker",
    description:
      "Check a statement descriptor, prefix, and suffix against Stripe's rules, and preview the card line.",
  },
  {
    path: "/tools/chargeback-rebuttal-letter",
    title: "Chargeback Rebuttal Letter Generator",
    nav: "Rebuttal letter",
    heading: "Chargeback rebuttal letter",
    description:
      "Pick a Stripe dispute reason, fill in a few fields, and copy a letter plus the evidence fields to fill.",
  },
  {
    path: "/tools/dunning-email-sequence",
    title: "Dunning Email Sequence Generator",
    nav: "Dunning emails",
    heading: "Dunning email sequence",
    description:
      "Draft a short email sequence for a decline category and a tone. The days match Foxhound's schedule.",
  },
  {
    path: "/decline-codes",
    title: "Stripe Decline Code Library",
    nav: "Decline code search",
    heading: "Decline code search",
    description:
      "Search the Stripe decline code library by the API code or a phrase. Underscores and hyphens both match.",
  },
];

/** A line on an existing post, so the post links to its tool and the newer guide without a body edit. */
export const POST_TOOL_NOTES: Record<
  string,
  { text: string; links: { to: string; label: string }[] }
> = {
  "stripe-billing-descriptor": {
    text: "Check a line against the rules, then walk the repair:",
    links: [
      { to: "/tools/statement-descriptor", label: "statement descriptor checker" },
      {
        to: "/blog/fix-a-confusing-stripe-statement-descriptor",
        label: "how to fix a confusing statement descriptor",
      },
    ],
  },
  "chargeback-rebuttal-letter": {
    text: "For one reason code, start from the template or the subscription example:",
    links: [
      { to: "/tools/chargeback-rebuttal-letter", label: "chargeback rebuttal letter generator" },
      {
        to: "/blog/answer-a-stripe-subscription-canceled-dispute",
        label: "how to answer a subscription_canceled dispute",
      },
    ],
  },
  "dunning-email-sequence": {
    text: "The words change with the decline. Draft a sequence, or read why each category differs:",
    links: [
      { to: "/tools/dunning-email-sequence", label: "dunning email sequence generator" },
      {
        to: "/blog/dunning-emails-for-each-decline-category",
        label: "dunning emails for each decline category",
      },
    ],
  },
  "stripe-decline-codes": {
    text: "Find one code from the API form or a phrase:",
    links: [
      { to: "/decline-codes", label: "decline code search" },
      { to: "/blog/look-up-a-stripe-decline-code", label: "look up a Stripe decline code" },
    ],
  },
};

export const TOOL_READING: Record<string, { to: string; label: string }[]> = {
  "/tools/statement-descriptor": [
    { to: "/blog/stripe-billing-descriptor", label: "What a Stripe billing descriptor is" },
    {
      to: "/blog/fix-a-confusing-stripe-statement-descriptor",
      label: "How to fix a confusing statement descriptor",
    },
  ],
  "/tools/chargeback-rebuttal-letter": [
    {
      to: "/blog/chargeback-rebuttal-letter",
      label: "How a chargeback rebuttal letter is structured",
    },
    {
      to: "/blog/answer-a-stripe-subscription-canceled-dispute",
      label: "How to answer a subscription_canceled dispute",
    },
  ],
  "/tools/dunning-email-sequence": [
    { to: "/blog/dunning-email-sequence", label: "When a dunning email should be sent" },
    {
      to: "/blog/dunning-emails-for-each-decline-category",
      label: "Dunning emails for each decline category",
    },
  ],
  "/decline-codes": [
    { to: "/blog/stripe-decline-codes", label: "How Stripe decline codes are grouped" },
    { to: "/blog/look-up-a-stripe-decline-code", label: "Look up a Stripe decline code" },
  ],
};
