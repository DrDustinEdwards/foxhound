export interface BlogSectionConfig {
  id: string;
  label: string;
  description: string;
  tagHref: string;
  slugs: string[];
}

export const SECTIONS: BlogSectionConfig[] = [
  {
    id: "payment-recovery",
    label: "Payment Recovery",
    description: "How failed payments happen, how to recover them, and how to prevent them.",
    tagHref: "/blog/tag/payment-recovery",
    slugs: [
      "dunning-emails-for-each-decline-category",
      "stripe-failed-payment-recovery",
      "how-to-reduce-involuntary-churn-stripe",
      "dunning-email-sequence",
      "expiring-cards-silent-mrr-killer",
    ],
  },
  {
    id: "disputes",
    label: "Dispute Handling",
    description:
      "Chargebacks, evidence, rebuttal letters, and how to prevent disputes before they file.",
    tagHref: "/blog/tag/disputes",
    slugs: [
      "fix-a-confusing-stripe-statement-descriptor",
      "answer-a-stripe-subscription-canceled-dispute",
      "stripe-disputes-guide",
      "what-is-friendly-fraud",
      "how-to-prevent-chargebacks",
      "visa-compelling-evidence-3",
    ],
  },
  {
    id: "subscription-intelligence",
    label: "Subscription Intelligence",
    description: "The billing signals that predict churn before your customers cancel.",
    tagHref: "/blog/tag/subscription-intelligence",
    slugs: [
      "subscription-intelligence-churn-prediction",
      "net-revenue-retention-guide",
      "annual-to-monthly-churn-signal",
      "payment-failure-as-churn-signal",
    ],
  },
  {
    id: "decline-codes",
    label: "Stripe Decline Codes",
    description: "Every major Stripe decline code, what it means, and the right recovery response.",
    tagHref: "/blog/tag/decline-codes",
    slugs: [
      "look-up-a-stripe-decline-code",
      "stripe-decline-codes",
      "stripe-generic-decline",
      "stripe-insufficient-funds",
      "stripe-do-not-honor",
    ],
  },
];
