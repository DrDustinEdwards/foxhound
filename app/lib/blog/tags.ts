// The canonical blog tags, read by the archive page, sitemap and llms.txt.
export const CANONICAL_TAGS = [
  "payment-recovery",
  "disputes",
  "subscription-intelligence",
  "decline-codes",
  "stripe-for-saas",
  "saas-pricing",
  "saas-metrics",
  "comparisons",
] as const;

const TAG_LABELS: Record<string, string> = {
  "payment-recovery": "Payment Recovery",
  disputes: "Dispute Handling",
  "subscription-intelligence": "Subscription Intelligence",
  "decline-codes": "Decline Codes",
  "stripe-for-saas": "Stripe for SaaS",
  "saas-pricing": "SaaS Pricing",
  "saas-metrics": "SaaS Metrics",
  comparisons: "Comparisons",
};

export function labelForTag(tag: string): string {
  return TAG_LABELS[tag] ?? tag.replace(/-/g, " ");
}
