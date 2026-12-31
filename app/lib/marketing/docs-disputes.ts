import { formatMoneyShort } from "@dustinedwards/site-runtime/money";
import { SMALL_DISPUTE_MINOR_UNITS } from "~/lib/disputes/triage";
import { RETENTION_DISPUTE_FILES_DAYS } from "~/lib/constants";
import { DISPUTE_FEE_PERCENT, DISPUTE_FEE_CAP_LABEL } from "~/lib/billing/page";
import { EVIDENCE_FILES_LIMITS_LINE } from "~/lib/disputes/evidence-files";
import { DEADLINE_SOON_DAYS, DEADLINE_URGENT_DAYS } from "~/lib/disputes/labels";
import type { DocGuide } from "~/lib/marketing/docs-content";

/** The amount under which every dispute is recommended accept (triage.ts). */
const SMALL_DISPUTE = formatMoneyShort(SMALL_DISPUTE_MINOR_UNITS, "usd");

export const DISPUTES_GUIDE: Omit<DocGuide, "datePublished"> = {
  slug: "disputes",
  title: "Disputes",
  description: "Foxhound drafts the evidence. You approve each submission or turn on auto-submit.",
  metaDescription:
    "Foxhound drafts the evidence for each Stripe dispute. You approve every submission or turn on auto-submit. See how triage and deadlines work.",
  heading: "Disputes",
  sections: [
    {
      heading: "How Disputes Works",
      body: [
        "A dispute opens on your connected Stripe account. Foxhound receives the webhook within seconds and begins building evidence. It pulls the prior charge history of the customer. It pulls the AVS and CVV results, the Stripe Radar score, and the 3D Secure result of the disputed charge. It pulls the subscription or purchase that the charge was for. For a payment that Foxhound recovered, it also pulls the emails sent to the customer about it. It records when each email was opened and clicked.",
        "Foxhound then scores the dispute. The triage recommendation is fight or accept. It comes with a confidence percentage. The evidence is staged as a draft. The dispute waits in Pending review for a person on your team. You review the draft and add what only you know. You approve it and Foxhound submits it to Stripe.",
        { kind: "widget", name: "dispute-states" },
        {
          kind: "note",
          body: "Foxhound hears about disputes by webhook. A dispute that opened before you connected Foxhound is not sent. Use Sync dispute from Stripe on your disputes dashboard to bring it in.",
        },
        {
          kind: "note",
          body: "The database enforces the approval step. No setting can turn it off. Nothing reaches Stripe without an approval.",
        },
      ],
    },
    {
      heading: "Dispute Triage",
      body: [
        { kind: "h3", text: "The Triage Score" },
        `Every dispute gets a recommendation of fight or accept. The recommendation has a confidence from 0 to 100. It comes from the dispute reason, the prior successful charges of the customer, the AVS and CVV results, the dispute amount, and whether you ship physical goods. The amount comes first. A dispute under ${SMALL_DISPUTE} is always recommended accept, whatever its reason. The recommendation and its reason show at the top of the dispute page and in the new-dispute email.`,
        { kind: "h3", text: "Fight Recommendations" },
        "A fight recommendation means the dispute is large enough to answer and the record supports you. One common signal is a customer who has paid you before without a dispute. Another is a charge where AVS and CVV passed. Another is a subscription that Stripe records show was active.",
        { kind: "h3", text: "Accept Recommendations" },
        `An accept recommendation has one of two causes. The first is a dispute under ${SMALL_DISPUTE} (5,000 in a currency without cents). Answering one costs more than it wins back. The second is weak evidence. A physical-goods order with no proof of delivery is an example.`,
        { kind: "h3", text: "Dispute Reasons" },
        "The reason code shapes the evidence and the likely outcome.",
        {
          kind: "list",
          items: [
            [
              { code: "fraudulent" },
              ". This is the strongest case for fighting when the customer has paid before and the card checks passed.",
            ],
            [
              { code: "subscription_canceled" },
              ". Cancellation evidence and email history matter most.",
            ],
            [
              { code: "unrecognized" },
              ". The customer does not recognize the charge. Earlier payments by the customer carry the case.",
            ],
          ],
        },
      ],
    },
    {
      heading: "Evidence Building",
      body: [
        { kind: "h3", text: "What Foxhound Includes" },
        "Foxhound stages these fields automatically. Each one is read from Stripe or from the records Foxhound keeps.",
        {
          kind: "steps",
          items: [
            [
              { strong: "Customer details." },
              " The name, email, billing address, and purchase IP on the disputed charge.",
            ],
            [
              { strong: "Product description." },
              " What the disputed payment was for. Your description from Dispute settings is added.",
            ],
            [
              { strong: "Service date." },
              " When the subscription started. The date the failed payment was detected is used when the start is not known.",
            ],
            [
              { strong: "Subscription." },
              " The subscription the disputed payment was for. It shows when the subscription started and whether it was canceled.",
            ],
            [
              { strong: "Customer communication." },
              " This applies when the charge is a payment Foxhound recovered. The field lists the emails sent to the customer about it. It shows when each was opened and clicked. Emails that were skipped or failed are never listed.",
            ],
            [
              { strong: "Additional notes." },
              " A short summary written by the AI model. It uses only the facts above, earlier payments by the customer, and the card security code and 3D Secure results when Stripe has them. The field is left for you when the model is not available.",
            ],
          ],
        },
        "The dispute page also shows the prior charge history, the AVS and CVV results, the Stripe Radar score, and the 3D Secure result. You can weigh them before you approve. The AVS results and the Radar score are for you and are not sent. The Additional notes field at the bottom of the evidence form is for everything else. Shipping details, support tickets, and correspondence go there.",
        { kind: "h3", text: "Evidence Already in Stripe" },
        "Your own system or someone in the Dashboard may have saved evidence on the dispute already. Foxhound shows that evidence and marks it as in Stripe. It drafts only the fields that are still empty. It never replaces that evidence. Approving submits both together.",
        { kind: "h3", text: "File Uploads" },
        `You can attach files to a dispute as additional evidence. You say what each file is, and Foxhound sends it to Stripe as that. ${EVIDENCE_FILES_LIMITS_LINE} Common attachments are signed contracts, usage logs, email correspondence, and screenshots. Every file goes with your response or Foxhound submits nothing and tells you why. Foxhound deletes its copy of the files ${RETENTION_DISPUTE_FILES_DAYS} days after the dispute closes. Stripe keeps the evidence it was sent.`,
        `At the same time, Foxhound removes the customer details from the dispute: the name, email address, billing address, IP address, card checks, payment history, shipping details, and written evidence. The outcome, amounts, dates, and Stripe IDs stay.`,
        {
          kind: "p",
          body: [
            "To capture a web page as a file, use the ",
            { link: "Chrome extension", to: "/tools/dispute-evidence-extension" },
            ". Click Capture evidence on the dispute page, then click the Foxhound icon on the page that supports your side.",
          ],
        },
      ],
    },
    {
      heading: "Submitting a Dispute",
      body: [
        "Review the staged evidence on the dispute page. Edit it and save. Then click Approve and submit. The button shows the fee Foxhound would charge if the dispute is won. Foxhound records who approved it. It submits the evidence you saved to Stripe through the API.",
        { kind: "h3", text: "Auto-Submit" },
        "Auto-submit is a switch in Dispute settings. When it is on, Foxhound submits the staged evidence 24 hours before the deadline for any dispute nobody has submitted. You can still review, edit, and submit the evidence yourself before then. Foxhound emails you when it has submitted, and also if it could not.",
        {
          kind: "note",
          body: "Every submission still carries the approval of a person. Turning auto-submit on is that approval. Foxhound records who turned it on and when. Each automatic submission names that person.",
        },
        { kind: "h3", text: "Deadlines" },
        `Each dispute shows the days left to respond. The count shows in the caution color when ${DEADLINE_SOON_DAYS} days or fewer remain. It shows in red when ${DEADLINE_URGENT_DAYS} days or fewer remain. The dispute says so once the deadline has passed. Foxhound emails a reminder 3 days before the deadline and again 1 day before it. The reminders stop once someone submits the dispute.`,
      ],
    },
    {
      heading: "Accepting a Dispute",
      body: [
        "Click Accept dispute on the dispute page and confirm. This closes the dispute at Stripe without submitting evidence. Stripe keeps its dispute fee.",
        "Use accept when the triage recommends it and the customer has a legitimate complaint. A weak case costs more time than it is likely to win back.",
      ],
    },
    {
      heading: "Settings",
      body: [
        { kind: "h3", text: "Product Description" },
        "A plain-English description of what you sell. Foxhound uses it as the product description in the evidence for every dispute. It helps most with unrecognized and subscription_canceled disputes.",
        { kind: "h3", text: "Ships Physical Goods" },
        "When this is on, the dispute page adds shipping fields to the evidence form. Triage then treats a not-received dispute without proof of delivery as one to accept. Leave it off for software and services.",
        { kind: "h3", text: "Auto-Submit" },
        "Submits the staged evidence 24 hours before the deadline for every dispute nobody has submitted. It is off by default.",
      ],
    },
    {
      heading: "Billing",
      body: [
        `Foxhound charges ${DISPUTE_FEE_PERCENT}% of each dispute it wins. The fee is capped at ${DISPUTE_FEE_CAP_LABEL} per dispute.`,
        "Nothing is charged on a dispute you lose or a dispute you accept. Nothing is charged on a dispute you handled yourself outside Foxhound. Stripe still charges its own dispute fees. The Fees owed card on the disputes dashboard shows what is still owed.",
      ],
    },
  ],
};
