export interface BlogSectionConfig {
  id: string;
  label: string;
  tagHref: string;
  slugs: string[];
}

export const SECTIONS: BlogSectionConfig[] = [
  {
    id: "payment-recovery",
    label: "Payment Recovery",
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
