import { recoveryRateTone } from "~/lib/dashboard/recovery-rate";
import { RECOVERY_RANGES } from "~/lib/dashboard/recovery-window";
import type { FeatureCadence } from "~/lib/marketing/features-cadence";
import type { FeatureSection } from "~/lib/marketing/features-content";

function recoveryRateBands(): { redMax: number; cautionMax: number } {
  let redMax = -1;
  let cautionMax = -1;
  for (let pct = 0; pct <= 100; pct++) {
    const tone = recoveryRateTone(pct);
    if (tone === "red") redMax = pct;
    if (tone === "caution") cautionMax = pct;
  }
  return { redMax, cautionMax };
}

export function visibilitySection({ nightly }: FeatureCadence): FeatureSection {
  const { redMax, cautionMax } = recoveryRateBands();
  const ranges = RECOVERY_RANGES.join(" / ");

  return {
    id: "visibility",
    label: "Visibility",
    title: "Visibility",
    features: [
      {
        name: "Recovery dashboard",
        description: `The dashboard shows your figures, your return, charts, and the recovery queue. Ranges are ${ranges}.`,
        product: "Recovery",
      },
      {
        name: "Recovery rate chart",
        description: `The daily recovery rate over the chosen range. The rate is colored by band: green above ${cautionMax}%, caution ${redMax + 1}-${cautionMax}%, and red at or below ${redMax}%.`,
        product: "Recovery",
      },
      {
        name: "Recovery timing chart",
        description:
          "A bar chart of when recoveries happen. It counts days since the payment failed.",
        product: "Recovery",
      },
      {
        name: "Email category chart",
        description: "Open rate and click rate for each decline category.",
        product: "Recovery",
      },
      {
        name: "Decline breakdown",
        description:
          "The share of failures in each category. Each category shows its recovery rate and trend.",
        product: "Recovery",
      },
      {
        name: "Payment detail timeline",
        description:
          "Every step in the sequence for a payment. Each step shows its status, time, result, and email preview.",
        product: "Recovery",
      },
      {
        name: "Sequence performance page",
        description: "Open, click, and recovery rate for each step across all sequences.",
        product: "Recovery",
      },
      {
        name: "Disputes dashboard",
        description:
          "Disputes that need action, the amount at stake, your win rate, and fees owed.",
        product: "Disputes",
      },
      {
        name: "Dispute evidence staging",
        description:
          "The full evidence draft before you submit it. It draws on the recovery history of the charge and the emails the customer received.",
        product: "Disputes",
      },
      {
        name: "Intelligence dashboard",
        description: `MRR, NRR trend, MRR movement chart, health score distribution, and the ${nightly} narrative.`,
        product: "Intelligence",
      },
      {
        name: "Customer health index",
        description:
          "All customers sorted by health score or by MRR. The lowest scores come first.",
        product: "Intelligence",
      },
      {
        name: "Customer detail page",
        description: "The health score and its factors, score history, predictions, and MRR.",
        product: "Intelligence",
      },
      {
        name: "Churn risk page",
        description:
          "MRR at risk by health band, the churn rate trend, and high-risk customers sorted by MRR.",
        product: "Intelligence",
      },
      {
        name: "MRR movement waterfall",
        description:
          "New, expansion, and reactivation MRR against contraction and churn. It runs week by week.",
        product: "Intelligence",
      },
      {
        name: "Audit results page",
        description:
          "Failed invoices, failed one-time payments, expiring cards, open disputes, and business health. The AI summary is at the top.",
        product: "Audit",
      },
      {
        name: "Audit history",
        description: "A signed-in account sees every past audit run on the audit dashboard.",
        product: "Audit",
      },
      {
        name: "Platform status in Help",
        description: "Live cron health (last run and status) visible at /help.",
        product: "Platform",
        internal: true,
      },
    ],
  };
}
