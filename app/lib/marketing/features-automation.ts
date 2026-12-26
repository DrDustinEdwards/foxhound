import { EXPIRING_CARD_DAYS_AHEAD, RECOVERY_MATURITY_DAYS } from "~/lib/constants";
import { RECOVERY_FEE_PERCENT } from "~/lib/billing/page";
import { capitalize } from "@drdustinedwards/site-helpers/text";
import type { FeatureCadence } from "~/lib/marketing/features-cadence";
import type { FeatureSection } from "~/lib/marketing/features-content";

export function automationSection({
  tick,
  billingWhen,
  auditWhen,
  nightly,
  Nightly,
  CardsCadence,
  daily,
  Monthly,
  auditCadence,
}: FeatureCadence): FeatureSection {
  const fee = `${RECOVERY_FEE_PERCENT}%`;

  return {
    id: "automation",
    label: "Automation",
    title: "Automation",
    features: [
      {
        name: `Recovery processing every ${tick} minutes`,
        description: `Picks due recovery steps and executes them every ${tick} minutes.`,
        product: "Recovery",
        internal: true,
      },
      {
        // Foxhound's dispute-reminders job rides the tick and runs auto-submit for accounts that turned it on; there is no clean-up job.
        name: `Dispute processing every ${tick} minutes`,
        description: `Checks dispute deadlines, fires reminders, and auto-submits evidence when you have turned it on, every ${tick} minutes.`,
        product: "Disputes",
        internal: true,
      },
      {
        name: `Win-back processing every ${tick} minutes`,
        description: `Executes win-back email steps on schedule, checked every ${tick} minutes.`,
        product: "Recovery",
        internal: true,
      },
      {
        name: "New card, charged right away",
        description: "Foxhound charges a newly saved card once for the open invoices on it.",
        product: "Recovery",
      },
      {
        name: `${CardsCadence} expiring card alerts`,
        description: `${CardsCadence}, Foxhound finds cards on active subscriptions that expire within ${EXPIRING_CARD_DAYS_AHEAD} days. It emails the customer a link to update the card.`,
        product: "Recovery",
      },
      {
        name: `${Nightly} intelligence scoring`,
        description: `Foxhound scores the health of every customer ${nightly}. Every paying customer also gets a churn prediction.`,
        product: "Intelligence",
      },
      {
        name: `${capitalize(daily)} MRR snapshots`,
        description: `Foxhound reads subscription data from Stripe and computes MRR, NRR, GRR, and the movement waterfall. The figures update ${nightly}. They also update once right after Stripe connects.`,
        product: "Intelligence",
      },
      {
        name: `${Monthly} recovery billing`,
        description: `Foxhound invoices ${fee} of matured recoveries on ${billingWhen}. A recovery matures once it has held for ${RECOVERY_MATURITY_DAYS} days. It is billed only when a Foxhound retry, card update, or email click came first. A payment that Stripe recovers is never billed.`,
        product: "Platform",
      },
      {
        name: `${capitalize(auditCadence)} audit auto-run`,
        description: `Foxhound runs the audit again on ${auditWhen} and emails you the results. Turn it on in Settings.`,
        product: "Audit",
      },
    ],
  };
}
