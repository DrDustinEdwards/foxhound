import {
  SEND_MAX_ATTEMPTS,
  SEND_RETRY_BACKOFF_MINUTES,
  WINBACK_UNFLAGGED_STEP1_HOURS,
} from "~/lib/constants";
import { DECLINE_CATEGORY_COUNT_WORD_LOWER } from "~/lib/marketing/decline-categories";
import { WIN_BACK_SCHEDULE } from "~/lib/recovery/schedule";
import { plural } from "@drdustinedwards/site-helpers/text";
import { listText } from "capsomer/behavior/hooks";
import type { FeatureCadence } from "~/lib/marketing/features-cadence";
import type { FeatureSection } from "~/lib/marketing/features-content";
import { minutesText } from "~/lib/marketing/features-cadence";

function hoursText(hours: number): string {
  return hours >= 24 && hours % 24 === 0 ? plural(hours / 24, "day") : plural(hours, "hour");
}

export function emailSection({ digestDay }: FeatureCadence): FeatureSection {
  const [, winStep2, winStep3] = WIN_BACK_SCHEDULE.map((s) => s.offsetHours);
  const backoff = listText(SEND_RETRY_BACKOFF_MINUTES.map(minutesText));

  return {
    id: "email",
    label: "Email and Communication",
    title: "Email and Communication",
    features: [
      {
        name: "Per-Category Email Sequences",
        description: `Each of the ${DECLINE_CATEGORY_COUNT_WORD_LOWER} decline categories has its own sequence. Timing and retries differ by category. A silent retry comes before any email where a retry can work.`,
        product: "Recovery",
      },
      {
        name: "One-Time Payment Emails",
        description:
          "A failed Checkout, Payment Link, or other one-time payment gets up to three emails. They go out about 1 hour, 3 days, and 7 days after the failure. Each has a link to finish paying. Foxhound never retries the card. It sends nothing when a payment has no customer email.",
        product: "Recovery",
      },
      {
        name: "AI-Written Subject Lines",
        description: "AI writes the subject line with the body of each email.",
        product: "Recovery",
      },
      {
        name: "Brand Voice Configuration",
        description:
          "Set one tone for all recovery emails. You can also set a tone for soft, expired, network, and fraud declines separately. It is under Settings and Brand voice.",
        product: "Recovery",
      },
      {
        name: "Fallback Templates",
        description:
          "A template email goes out when AI generation fails. A sequence never stalls on an AI failure.",
        product: "Recovery",
      },
      {
        name: "Open and Click Tracking",
        description:
          "Every recovery email tracks opens and clicks. A click that looks like a mail scanner is marked suspect and never billed.",
        product: "Recovery",
      },
      {
        name: "Email Suppression",
        description:
          "Foxhound checks the suppression list before every send. An address that hard-bounced or marked an email as spam is never mailed again. A customer who unsubscribed from you gets no more of your emails.",
        product: "Recovery",
      },
      {
        name: "Send Retry With Backoff",
        description: `Up to ${SEND_MAX_ATTEMPTS} send attempts, backing off ${backoff} between them. A send that still fails is marked Email failed on the payment and Foxhound is alerted, so sequences do not silently stop.`,
        product: "Recovery",
        internal: true,
      },
      {
        name: "Win-Back Email Sequences",
        description: `A customer who cancels a plan you still sell gets three emails. They go out at ${hoursText(WINBACK_UNFLAGGED_STEP1_HOURS)}, ${hoursText(winStep2)}, and ${hoursText(winStep3)}.`,
        product: "Recovery",
      },
      {
        name: "Expiring Card Email",
        description:
          "A template email links to your own card page or the Foxhound page. A card gets one alert per expiry month.",
        product: "Recovery",
      },
      {
        name: "Weekly Unified Digest",
        description: `One ${digestDay} morning email covers recovery stats, open disputes, and high-risk customers from Intelligence. Turn it on in Settings.`,
        product: "Platform",
      },
      {
        // REMINDER_BANDS in app/lib/disputes/notices.ts.
        name: "Dispute Deadline Reminders",
        description:
          "Foxhound emails you 3 days and 1 day before the evidence deadline of a dispute.",
        product: "Disputes",
      },
      {
        name: "List-Unsubscribe Headers",
        description:
          "Customer emails include RFC 8058 one-click List-Unsubscribe headers for CAN-SPAM compliance.",
        product: "Platform",
        internal: true,
      },
      {
        name: "Signed Unsubscribe Tokens",
        description:
          "Unsubscribe links use signed tokens. Confirming, or a mail client's one-click unsubscribe, stops your emails to that address immediately.",
        product: "Platform",
        internal: true,
      },
    ],
  };
}
