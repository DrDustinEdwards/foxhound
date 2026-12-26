import {
  CRITICAL_HEALTH_SCORE_MAX,
  HEALTH_SCORE_AT_RISK_THRESHOLD,
  INTELLIGENCE_REPORT_HOURLY_LIMIT,
} from "~/lib/constants";
import { WATCH_CEILING } from "~/lib/intelligence/health-band";
import { HEALTH_SIGNAL_LABELS } from "~/lib/intelligence/risk";
import { countWord } from "~/lib/marketing/decline-categories";
import type { DocGuide } from "~/lib/marketing/docs-content";

const signalCount = countWord(Object.keys(HEALTH_SIGNAL_LABELS).length).toLowerCase();

export const INTELLIGENCE_GUIDE: Omit<DocGuide, "datePublished"> = {
  slug: "intelligence",
  title: "Intelligence",
  description:
    "Customer health scores, churn risk, and MRR trends. Intelligence is free on every account.",
  heading: "Intelligence",
  sections: [
    {
      heading: "How Intelligence works",
      body: [
        "Each night Intelligence scores the customers it has synced from your Stripe account. Every customer gets a health score from 0 to 100. The score puts the customer in one of three bands.",
        { kind: "widget", name: "health-bands" },
        "The score sorts your customers. Use it to find the ones who need your attention before they leave.",
        {
          kind: "note",
          body: "Intelligence is free and on for every account. There is nothing to subscribe to and nothing to turn on.",
        },
      ],
    },
    {
      heading: "Health scores",
      body: [
        { kind: "h3", text: "The 0-100 score" },
        `Every customer starts from the same baseline. ${signalCount} signals move the score from there.`,
        {
          kind: "list",
          items: [
            [
              { strong: "Payment timing." },
              " Paying later and later against the due date pulls the score down. Paying early lifts it a little.",
            ],
            [
              { strong: "Billing changes." },
              " Changes to the plan, the billing interval, or the seat count pull it down.",
            ],
            [{ strong: "Refunds and disputes." }, " Each one on record pulls it down."],
            [
              { strong: "Recovery engagement." },
              " A customer loses points after failed payments with no engagement with a recovery email. The same applies when the last engagement was more than half a year ago.",
            ],
            [{ strong: "Tenure." }, " Long-standing customers gain points."],
            [
              { strong: "Card on file." },
              " A prepaid card on the latest failed payment pulls it down a little.",
            ],
          ],
        },
        "A customer with none of these on record keeps the baseline score.",
        { kind: "widget", name: "customer-columns" },
        { kind: "h3", text: "Score thresholds and colors" },
        {
          kind: "p",
          body: [
            { badge: 20 },
            ` Below ${HEALTH_SCORE_AT_RISK_THRESHOLD}, at risk. `,
            { badge: 50 },
            ` ${HEALTH_SCORE_AT_RISK_THRESHOLD} to ${WATCH_CEILING - 1}, watch. `,
            { badge: 82 },
            ` ${WATCH_CEILING} and above, healthy.`,
          ],
        },
        {
          kind: "note",
          body: `The bands are strict at the edges. Anything below ${HEALTH_SCORE_AT_RISK_THRESHOLD} is at risk. A score of ${HEALTH_SCORE_AT_RISK_THRESHOLD - 1} reads as at risk and ${HEALTH_SCORE_AT_RISK_THRESHOLD} reads as watch. The badges and bands above use the same number the engine scores with.`,
        },
      ],
    },
    {
      heading: "Recommendations",
      body: [
        { kind: "h3", text: "Four action types" },
        "Intelligence gives each customer one of four recommendations.",
        {
          kind: "list",
          items: [
            [
              { strong: "Personal outreach." },
              " This is for a high-value customer who shows disengagement or a history of failures. It is also for a customer who used to recover well and has stopped opening emails. Reach out directly.",
            ],
            [
              { strong: "Continue automated." },
              " The automated flow is doing its job. You need to do nothing.",
            ],
            [
              { strong: "Continue automated (priority)." },
              " This is for a high-value customer without enough history to judge yet. Foxhound flags the customer for you to watch.",
            ],
            [
              { strong: "Continue automated (deprioritize)." },
              " This is for a customer who is not high value and has weak engagement or a weak recovery history. The automated sequence continues on its usual timing.",
            ],
          ],
        },
        "Customers who need action appear on the Recommendations page, grouped by action type. Personal outreach shows under Reach out personally. Priority shows under Watch closely. Each group lists the highest MRR first. Customers on continue automated or continue automated (deprioritize) are left off the page. They need nothing from you.",
      ],
    },
    {
      heading: "Churn risk",
      body: [
        "The churn page splits your MRR across the three health bands. It shows how many customers are in each band. It tells you how much money sits with at-risk customers.",
        "The high-risk customers are listed below that. The highest monthly contribution comes first.",
      ],
    },
    {
      heading: "MRR trends",
      body: [
        "The Intelligence dashboard charts total MRR and MRR by plan. It charts net revenue retention over the last 90 days. A figure above 100% means expansion outran churn. It also charts MRR movement by week as new, expansion, reactivation, contraction, and churn.",
        "A week can gain and lose a lot of MRR while its total barely moves. The movement chart shows that. Customer data is synced from Stripe every day. It is also synced once right after you connect. Each bar is a week of those days.",
      ],
    },
    {
      heading: "Monthly narrative",
      body: [
        "Each night after scoring, Foxhound writes a short narrative for the account. It covers total MRR, how it moved, and the MRR at risk. It has a line on each of the at-risk customers that matter most. It is written from a template. It uses only the scores and signals Foxhound computed.",
        "The narrative for the current month is on the Intelligence dashboard. It is rewritten each night. Every month keeps its own narrative under Reports.",
        `You can also generate the report for this month from the dashboard yourself. The limit is ${INTELLIGENCE_REPORT_HOURLY_LIMIT} times an hour.`,
      ],
    },
    {
      heading: "Settings",
      body: [
        { kind: "h3", text: "Health alert" },
        `The Alerts section of Settings and Notifications lets you set a threshold. A high-risk customer has a health score of ${CRITICAL_HEALTH_SCORE_MAX} or below. You can set the threshold on the number of high-risk customers or on the MRR they carry. The alert fires when the figure drops below your number or rises above it. Foxhound checks after each recovery run. It records each breach under Recent triggers on that page. It sends the alert by email or to Slack. Each alert is sent no more than once a day. Foxhound does not alert on the score of one customer.`,
      ],
    },
  ],
};
