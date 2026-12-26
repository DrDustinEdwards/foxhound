import {
  DECLINE_CATEGORY_COUNT_WORD_LOWER,
  DECLINE_CATEGORY_PHRASE,
} from "~/lib/marketing/decline-categories";
import type { FeatureCadence } from "~/lib/marketing/features-cadence";
import type { FeatureSection } from "~/lib/marketing/features-content";

export function intelligenceSection({ nightly, Nightly }: FeatureCadence): FeatureSection {
  return {
    id: "intelligence",
    label: "Classification and Scoring",
    title: "Classification and Scoring",
    features: [
      {
        name: "Decline Classification",
        description: `Foxhound maps every Stripe decline code to one of ${DECLINE_CATEGORY_COUNT_WORD_LOWER} categories: ${DECLINE_CATEGORY_PHRASE}. Each category has its own sequence.`,
        product: "Recovery",
      },
      {
        name: "Fraud Decline Detection",
        description:
          "A decline in the fraud category is never retried. The customer gets emails only.",
        product: "Recovery",
      },
      {
        name: "Customer Health Scoring",
        description:
          "Each customer gets a score from 0 to 100. It draws on payment timing, billing changes, refunds, disputes, engagement with recovery emails, tenure, and a prepaid card on file.",
        product: "Intelligence",
      },
      {
        // The nightly scoring batch writes one per customer (ai-run.server.ts) from rules that produce four actions (recommend.ts).
        name: "4 Recommendation Types",
        description:
          "Every customer gets one of four: personal outreach, continue automated, continue automated (priority), or continue automated (deprioritize).",
        product: "Intelligence",
      },
      {
        name: "AI Recovery Email Generation",
        description:
          "Claude writes each email in your brand voice. Your own email is used when you have written one. A template replaces any copy that reveals the schedule.",
        product: "Recovery",
      },
      {
        name: "AI Audit Summary",
        description: "Every audit result opens with an AI summary in plain English.",
        product: "Audit",
      },
      {
        name: `${Nightly} Narrative`,
        description: `A plain-English account of your MRR and at-risk customers, written ${nightly}. It comes from a template and states only the numbers.`,
        product: "Intelligence",
      },
      {
        name: "Cross-Product Dispute Signal",
        description:
          "Won and lost disputes go on the Intelligence record of each customer. Disputes count against the health score.",
        product: "Disputes",
      },
      {
        name: "Card Account Updater Advisory",
        description:
          "The audit counts the cards that the Stripe Card Account Updater refreshed. It shows that count beside the expired-card declines in the same window.",
        product: "Audit",
      },
      {
        name: "Renewal Noise Filtering",
        description:
          "Foxhound waits on a temporary decline while Stripe retries. Its sequence starts when Stripe stops. A Stripe retry event never starts a duplicate. Expired, fraud, and revoked declines start at once.",
        product: "Recovery",
      },
    ],
  };
}
