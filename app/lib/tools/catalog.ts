// The public tools: /tools and the page titles.

export interface PublicTool {
  path: string;
  /** Document title, without the " - Foxhound" suffix. */
  title: string;
  /** Card heading on /tools. */
  heading: string;
  description: string;
}

export const TOOLS_PATH = "/tools";

export const PUBLIC_TOOLS: PublicTool[] = [
  {
    path: "/tools/statement-descriptor",
    title: "Stripe Statement Descriptor Checker",
    heading: "Statement Descriptor Checker",
    description:
      "Check a statement descriptor against the Stripe rules. See the line a customer reads on a card statement.",
  },
  {
    path: "/tools/chargeback-rebuttal-letter",
    title: "Chargeback Rebuttal Letter Generator",
    heading: "Chargeback Rebuttal Letter",
    description:
      "Pick a Stripe dispute reason and fill in a few fields. Copy the letter and the list of evidence to attach.",
  },
  {
    path: "/tools/dispute-evidence-extension",
    title: "Stripe Dispute Evidence Extension for Chrome",
    heading: "Dispute Evidence Extension",
    description:
      "Capture the pages that support your side of a dispute. Put them in one PDF for Stripe, or add them to the dispute in Foxhound.",
  },
  {
    path: "/tools/grok-bot",
    title: "Free Grok Bot for Stripe Disputes and Declined Cards",
    heading: "Dispute Bot for Grok Bot",
    description:
      "Paste a dispute or a declined payment. The bot says what to do, finds your proof, and writes the response.",
  },
  {
    path: "/tools/dunning-email-sequence",
    title: "Dunning Email Sequence Generator",
    heading: "Dunning Email Sequence",
    description: "Draft the emails for one kind of decline. The days match the Foxhound sequence.",
  },
  {
    path: "/decline-codes",
    title: "Stripe Decline Code Library",
    heading: "Decline Code Search",
    description: "Search Stripe decline codes by the code or a phrase.",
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
    {
      to: "/tools/dispute-evidence-extension",
      label: "Put the letter and your evidence in one PDF with the Chrome extension",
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
