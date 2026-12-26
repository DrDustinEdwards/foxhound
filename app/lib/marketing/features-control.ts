import { AUDIT_LOOKBACK_DAYS, ALERT_METRICS } from "~/lib/constants";
import { LOOKBACK_OPTIONS } from "~/lib/settings/audit-settings";
import { SMALL_DISPUTE_MINOR_UNITS } from "~/lib/disputes/triage";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import { listText } from "capsomer/behavior/hooks";
import type { FeatureCadence } from "~/lib/marketing/features-cadence";
import type { FeatureSection } from "~/lib/marketing/features-content";

export function controlSection({ auditWhen, auditCadence }: FeatureCadence): FeatureSection {
  const lookbacks = listText(LOOKBACK_OPTIONS.map(String), "or");

  return {
    id: "control",
    label: "Control",
    title: "Control",
    features: [
      {
        name: "Stop recovery",
        description:
          "Stop recovery on a payment for good from its page. No further steps run. The subscription is never touched.",
        product: "Recovery",
      },
      {
        name: "Run the next step now",
        description: "Run the next scheduled step for any payment in an active sequence.",
        product: "Recovery",
      },
      {
        name: "Resend email step",
        description:
          "Resend the last email sent for a payment. The suppression list is checked first.",
        product: "Recovery",
      },
      {
        name: "Manual payment recovery",
        description:
          "Mark a payment recovered by hand from its page. A manual recovery is never billed.",
        product: "Recovery",
      },
      {
        name: "Payment notes",
        description: "Add an internal note to any payment.",
        product: "Recovery",
      },
      {
        name: "Submit dispute evidence",
        description:
          "Review the drafted evidence and edit any field. Attach files. Approve it to submit to Stripe. The button states the fee.",
        product: "Disputes",
      },
      {
        name: "Fight or accept advice",
        description: `Each dispute gets a recommendation to fight or accept and the reason. Foxhound suggests accepting a US dollar dispute under ${formatMoney(SMALL_DISPUTE_MINOR_UNITS, "usd")}.`,
        product: "Disputes",
      },
      {
        name: "Accept dispute",
        description:
          "Close a dispute without submitting evidence. An accepted dispute has no Foxhound fee.",
        product: "Disputes",
      },
      {
        name: "Audit lookback days",
        description: `Choose how far back the audit reads: ${lookbacks} days. The default is ${AUDIT_LOOKBACK_DAYS}.`,
        product: "Audit",
      },
      {
        name: "Audit auto-run toggle",
        description: `Turn on the ${auditCadence} audit in Settings. It runs on ${auditWhen} and emails you the results.`,
        product: "Audit",
      },
      {
        name: "Alert thresholds",
        description: `Set an alert on any of ${ALERT_METRICS.length} metrics. Choose the threshold and whether it fires above or below. Alerts go to email or Slack.`,
        product: "Platform",
      },
      {
        name: "Email settings",
        // The notification email is the account's, on the notifications page, not the connection's.
        description:
          "Set the sender name, reply-to address, and your own card page for each Stripe connection. Send a test email to your own address.",
        product: "Platform",
      },
      {
        name: "Merchant context",
        // Those two are kept in Dispute settings for evidence and triage; the recovery email context is industry, customer type and MRR.
        description:
          "Recovery emails use your industry, customer type, and MRR. Dispute evidence uses your product description and whether you ship physical goods.",
        product: "Recovery",
      },
      {
        name: "Theme toggle",
        description:
          "Dark/light mode toggle. Saved to your account when signed in, a cookie otherwise.",
        product: "Platform",
        internal: true,
      },
      {
        name: "Team seats",
        description: "Invite teammates by email from Settings and Team.",
        product: "Platform",
      },
    ],
  };
}
