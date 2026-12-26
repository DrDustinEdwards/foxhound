import { RECOVERY_FEE_PERCENT } from "~/lib/billing/page";
import { SUPPORT_EMAIL } from "~/lib/seo/jsonld";
import {
  BULK_ACTION_CONFIRM_THRESHOLD,
  BULK_ACTION_MAX_PER_SUBMISSION,
  MAX_CARD_ATTEMPTS_PER_INVOICE,
  RECOVERY_SWITCH_LABEL,
  EMAIL_ENGAGEMENT_WINDOW_DAYS,
  ONE_TIME_EMAILS_TOGGLE_LABEL,
  RECOVERY_MATURITY_DAYS,
} from "~/lib/constants";
import { CLICK_SUSPECT_MIN_SECONDS } from "~/lib/email/constants";
import { RECOVERY_RANGES } from "~/lib/dashboard/recovery-window";
import { listText } from "capsomer/behavior/hooks";
import { RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";
import type { DocGuide } from "~/lib/marketing/docs-content";

const NETWORK_FIRST = RECOVERY_SCHEDULES.network[0]!;
const EXPIRED_RETRY_DAY =
  RECOVERY_SCHEDULES.expired.find((s) => s.stepType === "retry_day21")!.offsetHours / 24;

export const RECOVERY_GUIDE: Omit<DocGuide, "datePublished"> = {
  slug: "recovery",
  title: "Recovery",
  description:
    "What Foxhound recovers, how to manage failed payments, and what each dashboard number means.",
  heading: "Recovery sequences",
  sections: [
    {
      heading: "What Foxhound recovers",
      body: [
        "Foxhound recovers four kinds of failed payment. The first kind is the main work. It covers subscriptions and invoices that Stripe charges automatically. The other three kinds cover payments that Stripe does not charge on a schedule. Every payment in the list is labeled with its kind.",
        {
          kind: "table",
          label: "What Foxhound recovers",
          columns: ["Kind", "What it is", "What Foxhound does"],
          rows: [
            [
              "Subscription or invoice",
              "A subscription or invoice Stripe charges automatically.",
              "Foxhound retries the stored card where the decline allows it. It emails the customer a link to a page for updating the card.",
            ],
            [
              "Invoice paid by hand",
              "An invoice you send for the customer to pay (send_invoice in Stripe).",
              "The customer tries a card on the invoice and it is declined. Foxhound emails a link that opens the Stripe page for that invoice. Foxhound never charges a card for these.",
            ],
            [
              "Checkout payment or Payment Link payment",
              "A one-time payment in Stripe Checkout or a Payment Link.",
              "A card is declined and the customer leaves without paying. Foxhound emails a link back to that checkout. The link opens the same session while it is open. After that it opens the Payment Link or your own return page.",
            ],
            [
              "One-time payment",
              "Any other one-time payment. Examples are your own checkout built on PaymentIntents and a payment created in the Stripe Dashboard.",
              "Foxhound emails a link to a page it hosts. The page holds the Stripe payment form. The form completes the original payment. Your systems see that same payment succeed.",
            ],
          ],
        },
        "Disputes are separate. They have their own guide.",
        { kind: "h3", text: "How one-time payments are handled" },
        "Checkout payments and one-time payments follow the same rules.",
        {
          kind: "list",
          items: [
            "Foxhound sends three emails. They go out about 1 hour, 3 days, and 7 days after the failure. It never retries a one-time payment.",
            "The first email waits an hour because most people try another card on the spot.",
            "Nothing is sent when the customer has since paid the same amount another way. That payment is recorded as recovered.",
            "Recovery stops when you cancel the payment.",
            "A failure can be more than a week old when Foxhound first sees it. History read when you install is one example. That failure shows in the dashboard and is not emailed.",
            "A payment with no customer email on it shows as not recoverable by email. Nothing is sent.",
            "One customer is emailed about one one-time payment at a time. A second failed payment from the same address waits and shows as Waiting. Its emails start when recovery of the first payment ends. The oldest waiting payment goes first. Its first email again waits an hour. A waiting payment that is paid or canceled is recorded as usual and never emailed.",
            "A Checkout or Payment Link session that expired after the failed attempt still counts. The emails send the customer back through the Payment Link or your return page. A session with nowhere left to pay is not taken in.",
            "Each payment is dated when it failed. That holds for history read when you install. The emails start from when Foxhound took the payment in. The first email still waits an hour.",
          ],
        },
        `The emails say only that the payment did not go through, that the customer was not charged, and where to finish it. The switch "${ONE_TIME_EMAILS_TOGGLE_LABEL}" in Settings and Email controls them. It is on by default. It works apart from "${RECOVERY_SWITCH_LABEL}". That switch still gates all sending. One-time failures still show in the dashboard when the one-time switch is off.`,
        {
          kind: "note",
          body: "The page for a one-time payment loads Stripe.js from js.stripe.com. Card details go straight to Stripe. They never touch Foxhound servers. A card update through Stripe Checkout works the same way.",
        },
        { kind: "h3", text: "What it costs" },
        `The fee is ${RECOVERY_FEE_PERCENT}% for all four kinds. It applies only to a recovery that followed a Foxhound retry or a click in a Foxhound email. A customer who pays on their own is free.`,
      ],
    },
    {
      heading: "Managing payments",
      body: [
        { kind: "h3", text: "Reading the payments list" },
        {
          kind: "p",
          body: [
            "The list at ",
            { link: "/recovery/payments", to: "/recovery/payments" },
            " holds every failed payment Foxhound has detected, of every kind it recovers. The newest comes first. A row carries the customer name and email, the amount, the decline category, the current status, and when the failure was detected. Open any row to see the page for that payment.",
          ],
        },
        { kind: "h3", text: "Filtering and search" },
        {
          kind: "list",
          items: [
            [{ strong: "Search." }, " Matches on customer name, email, or plan name."],
            [{ strong: "Status tabs." }, " All, Active, Recovered, Canceled, and Failed."],
            [{ strong: "Decline category." }, " Narrows to one of the six categories."],
            [{ strong: "Date range." }, " Filters on when the failure was detected."],
            [{ strong: "Amount range." }, " A slider from your smallest amount to your largest."],
            [{ strong: "Sort." }, " Newest first, oldest first, or by amount."],
          ],
        },
        "Every filter is a URL parameter. You can bookmark a filtered view or send it to someone else. It opens the same way for them.",
        { kind: "h3", text: "Rows per page" },
        "The selector above the table shows 10, 25, 50, 100, or all of them. It starts at 25.",
        { kind: "h3", text: "Understanding payment statuses" },
        "A payment is in one of five states. They are Stripe retrying, active, recovered, canceled, and failed unrecovered. Every page labels the last one Failed. A one-time payment that Foxhound chose not to email about is labeled Not emailed, with the reason. It sits under the Failed tab. A one-time payment waiting behind another from the same customer is labeled Waiting. It shows under All.",
        {
          kind: "list",
          items: [
            [
              { strong: "Stripe retrying." },
              " Stripe is still attempting the payment on its own schedule. Foxhound is watching. It has planned no steps yet.",
            ],
            [{ strong: "Active." }, " The sequence is running. At least one step is still ahead."],
            [{ strong: "Recovered." }, " The payment was paid. Every remaining step was canceled."],
            [
              { strong: "Canceled." },
              " You stopped the recovery or canceled a one-time payment. A subscription that ended also cancels its recovery.",
            ],
            [
              { strong: "Failed." },
              " Every step ran and the payment did not come back. Nothing further happens automatically.",
            ],
          ],
        },
        { kind: "widget", name: "payment-statuses" },
        { kind: "h3", text: "Reading a payment detail page" },
        "The page for a payment carries its whole timeline, from detection to the most recent step. Each step shows what kind it is, when it was scheduled, when it ran, and what came back. An email step shows the subject and the body that was sent. A retry step shows what Stripe answered.",
        { kind: "widget", name: "payment-timeline" },
        "Opens and clicks are recorded per email step. You can see whether a message was read and whether the card-update link was followed. The click is the one that matters for billing.",
        { kind: "h3", text: "Manual actions on a payment" },
        {
          kind: "list",
          items: [
            [
              { strong: "Trigger next step now." },
              " Runs the next pending step now. It does not wait for the scheduled time.",
            ],
            [
              { strong: "Mark as recovered." },
              " Closes the payment and cancels the rest of the sequence. Use it when the customer paid some other way that Foxhound cannot see. A payment you mark recovered is never billed.",
            ],
            [
              { strong: "Stop recovery." },
              " Stops every future step for that payment. It does not touch the subscription.",
            ],
            [
              { strong: "Resend last email." },
              " Sends the last email again and records it as its own step.",
            ],
            [
              { strong: "Note." },
              " A field for your own reference. It is never sent to the customer.",
            ],
          ],
        },
        {
          kind: "note",
          body: "Foxhound has no control for rewriting a pending email. Each email is written at send time from the customer, the decline, and your brand voice. No draft exists to edit before then.",
        },
        { kind: "h3", text: "Bulk actions" },
        `Select rows with the checkboxes. A bar appears at the bottom of the screen. You can trigger the next step, mark recovered, or stop recovery for every selected payment at once. Foxhound asks you to confirm above ${BULK_ACTION_CONFIRM_THRESHOLD} payments. One submission carries at most ${BULK_ACTION_MAX_PER_SUBMISSION}. Each payment is reported separately. Any that did not go through stay selected.`,
        {
          kind: "note",
          body: "There is no undo. Stop recovery ends the remaining steps for every selected payment.",
        },
        { kind: "h3", text: "Exporting to CSV" },
        "Export CSV in the list header downloads the payments on screen. That means this page with your filters, sort, and rows per page. Choose All in rows per page to export every payment that matches your filters.",
      ],
    },
    {
      heading: "Recovery sequences",
      body: [
        { kind: "h3", text: "How sequences are built by decline type" },
        "Declines are sorted into six categories: soft, network, expired, fraud, revoked, and unknown. Each category has its own schedule of up to thirty days. The schedule fits what is wrong with the payment. Foxhound first retries a payment that can be retried. The customer sees no email before that retry. The first email goes out after it and carries a hosted card-update link.",
        { kind: "widget", name: "decline-categories" },
        "This is the sequence for a subscription or invoice that Stripe charges automatically. Invoices paid by hand, Checkout payments, and one-time payments follow their own rules. Those rules are under What Foxhound recovers. The steps for each category are shown below in order. They come from the schedule table the engine runs.",
        { kind: "widget", name: "sequence-timelines" },
        {
          kind: "p",
          body: [
            { strong: "Why so few retries for expired cards, and none for fraud?" },
            ` A retry on an expired card fails every time until the card is updated. The card networks do not allow a retry of the same card number and expiry. An expired card gets one retry on day ${EXPIRED_RETRY_DAY}. It charges only if the card has changed since the decline. That happens when the Stripe card updater gave it a new expiry or the customer saved another card. The step is skipped when the card has not changed. A retry on a blocked card can draw further flags with the issuer. Fraud gets no retry for that reason. Recovery in both cases depends on the customer acting. The emails ask for that. A revoked mandate gets a single email for the same reason. An unknown decline gets emails only. Foxhound does not retry a code it has not classified.`,
          ],
        },
        {
          kind: "p",
          body: [
            {
              strong: `Why does network get an early retry at ${NETWORK_FIRST.offsetHours} hours?`,
            },
            " Network errors usually pass. A processor fault or a bank that is briefly unavailable causes most of them. Most clear within a few hours. The early retry catches those before any email is needed.",
          ],
        },
        {
          kind: "p",
          body: [
            { strong: "What happens when a customer saves a new card?" },
            " Foxhound charges the new card for the failed payment at once. The decline type does not matter. The customer can save the card on the Foxhound card page, in the Stripe billing portal, or on your own page. This still works for thirty days after a sequence has run out. A payment that Stripe is still retrying is left to Stripe.",
          ],
        },
        {
          kind: "p",
          body: [
            { strong: "What if a customer has several failed payments?" },
            " One email asks for all of them. This applies when a customer owes you for more than one invoice. The first email due names every invoice and the total. It replaces the next email for each other payment when that email was due within three days. An email you edited yourself is still sent. Each payment keeps its own timeline. One-time payments are never combined.",
          ],
        },
        {
          kind: "p",
          body: [
            { strong: "What if I delete a customer in Stripe?" },
            " Foxhound stops the emails and retries for that customer. It removes the name, the email, and the text of the emails it sent. It keeps the amounts, dates, and Stripe ids of the payments. It keeps any unsubscribe or bounce. It keeps your dispute records.",
          ],
        },
        {
          kind: "p",
          body: [
            { strong: "What else changes the schedule?" },
            ` The sequence for a subscription ends a day before the next invoice. On a monthly plan the last steps come sooner or are left out. One card is tried at most ${MAX_CARD_ATTEMPTS_PER_INVOICE} times on an invoice. That count includes the attempts Stripe makes. A customer with an open or lost dispute is not charged.`,
          ],
        },
        { kind: "h3", text: "Reading the sequence performance page" },
        {
          kind: "p",
          body: [
            "The page at ",
            { link: "/recovery/sequence", to: "/recovery/sequence" },
            " reads across your whole recovery history by category. For each email step it shows how many went out, the open rate, the click rate, and the most recent subject line. A retry step shows how often the retry worked.",
          ],
        },
        { kind: "h3", text: "How recovery emails are written" },
        "Every email is written at send time. The AI is given the first name of the customer, the plan, the amount, the length of time as a customer, the decline category, the place of the message in the sequence, and your brand voice. It is also given your merchant context when you have set it.",
        "The result is checked before it is sent. The check rejects hollow phrasing, hedging, and anything that reads like a billing system wrote it. The template is sent in place of a rejected email. The AI layer never holds up delivery.",
        {
          kind: "tip",
          body: "Send test email under Settings and Email delivers a real email to your own address through the same sending path. You can read what a customer would get before anything fails.",
        },
      ],
    },
    {
      heading: "Understanding your dashboard",
      body: [
        { kind: "h3", text: "Stat cards" },
        "Nine stat cards sit on the recovery dashboard. Three are across the top. Six are further down under the recovery queue. They read the last 30 days whatever range is selected.",
        {
          kind: "table",
          label: "Dashboard stat cards",
          columns: ["Card", "What it shows"],
          rows: [
            ["Recovered (30d)", "What came back in the last 30 days."],
            [
              "Currently at risk",
              "The total across every payment still in an active sequence. Its share of your MRR shows when Foxhound has an MRR figure.",
            ],
            [
              "Recovery rate",
              "The share of failed payments that came back. It is colored by band. Below target is 20% or less. Near target is 21% to 35%. Above target is 36% or more.",
            ],
            ["Active sequences", "How many payments are being worked right now."],
            ["Win-backs active", "How many canceled customers are in a win-back sequence."],
            ["Cards expiring", "Cards inside the alert window."],
            ["Avg days to recovery", "How long a recovery takes, on average."],
            ["Best category", "Which decline category is recovering best for you."],
            [
              "Emails sent",
              "Recovery emails sent in the last 30 days, with their open and click rates.",
            ],
          ],
        },
        { kind: "h3", text: "Date range filter" },
        `The ${listText(RECOVERY_RANGES)} buttons in the dashboard header change the window for the trend charts, the decline breakdown, the win-back panel, and the payments preview. The recovery timing chart stays on the last 30 days. The stat cards do too. The range starts at 30 days.`,
        "The recovery queue always shows the steps due in the next 48 hours.",
        "The email deliverability panel sits under the stat cards and follows the range. It shows the share of the emails Foxhound sent that bounced or were reported as spam. Foxhound records each bounce and spam report against the account that sent the email. The panel says so when there are none in the range. It shows no delivered rate. Foxhound does not record delivery.",
        { kind: "h3", text: "ROI widget" },
        `The Foxhound-attributed revenue panel shows what Foxhound recovered this month and over all time. It counts only recoveries that followed a Foxhound action. It shows the ${RECOVERY_FEE_PERCENT}% fee on each and what you keep. This month counts every such recovery since the 1st. It shows the fee each will carry once it has held for ${RECOVERY_MATURITY_DAYS} days. All time counts the recoveries that have held for ${RECOVERY_MATURITY_DAYS} days. Those are the ones Foxhound bills.`,
        "A recovery is billable only when a Foxhound action came before the payment. Three actions count. A scheduled retry succeeded. A recovery email was clicked or otherwise engaged. An open alone does not count. A card was updated through a Foxhound page. Everything else is recorded, shown to you, and never billed. That covers the recoveries Stripe makes by itself and a payment the customer makes on their own. This is the same for all four kinds of payment.",
        `A click counts only if it came within ${EMAIL_ENGAGEMENT_WINDOW_DAYS} days before the payment came back. A customer who clicks and then pays two months later was not brought back by that email. That recovery is recorded as a Stripe recovery and is free.`,
        {
          kind: "note",
          body: `Some clicks are not people. Corporate mail scanners follow every link in a message before it reaches the inbox. A click is marked suspect when it arrives within ${CLICK_SUSPECT_MIN_SECONDS} seconds of the email being sent. A click on a link no human can see is also marked suspect. A suspect click shows on the ledger with its reason. It is never billed.`,
        },
        { kind: "h3", text: "Recovery rate benchmark" },
        "The dashboard shows no outside benchmark beside your rate. Its color comes from the bands above.",
        { kind: "h3", text: "Webhook health indicator" },
        "A badge in the dashboard header shows whether Stripe is still reaching Foxhound. A webhook inside the last day reads as receiving normally. Nothing for a day reads as quiet. Nothing for more than three days is flagged as a problem to check. A new connection that has not seen a webhook yet says so.",
      ],
    },
    {
      heading: "Troubleshooting",
      body: [
        { kind: "h3", text: "A payment is not being detected" },
        {
          kind: "list",
          items: [
            [
              { strong: "Is the Stripe account still connected?" },
              " Settings and Stripe connections lists every live connection on this account.",
            ],
            [
              { strong: "Has Stripe finished its own retries?" },
              " The payment appears as soon as it fails. It is marked as one Stripe is retrying. The Foxhound sequence starts when Stripe stops.",
            ],
            [
              { strong: "Is it a one-time payment?" },
              " Foxhound learns of a failed one-time payment from the Stripe payment_intent.payment_failed event. It needs a working webhook like any other payment. A failure that was more than a week old when Foxhound first saw it is shown and not emailed.",
            ],
            [
              { strong: "Is the payment on the account you are looking at?" },
              " Check the account switcher in the header if you hold more than one.",
            ],
            [
              { strong: "Is Stripe still reaching Foxhound?" },
              " The webhook health badge on the dashboard says so.",
            ],
          ],
        },
        { kind: "h3", text: "Emails are not sending" },
        {
          kind: "list",
          items: [
            [
              { strong: "Is the address suppressed?" },
              " A customer who unsubscribed, hard bounced, or reported an email as spam is suppressed. Foxhound will not send to that address again.",
            ],
            [
              { strong: "Is there a customer email on the payment?" },
              " A payment with no customer email shows as not recoverable by email. Nothing is sent.",
            ],
            [
              { strong: "Is the right switch on?" },
              ` Settings and Email holds two switches. "${RECOVERY_SWITCH_LABEL}" gates every email and every retry. "${ONE_TIME_EMAILS_TOGGLE_LABEL}" gates the emails for Checkout and one-time payments.`,
            ],
            [
              { strong: "Is the step due yet?" },
              " The timeline on the payment page shows when each step is scheduled.",
            ],
          ],
        },
        {
          kind: "note",
          body: "An unsubscribe applies between that customer and you. No later sequence of yours emails that customer again. Emails from other businesses to that customer are not affected. An address that hard-bounced or reported spam is never emailed again by anyone on Foxhound.",
        },
        { kind: "h3", text: "Recovery rate seems low" },
        {
          kind: "list",
          items: [
            [
              { strong: "How many closed payments are behind it?" },
              " A rate over a few payments moves with each one. Give it a billing cycle.",
            ],
            [
              { strong: "What is the decline mix?" },
              " Fraud and revoked declines recover less often. The decline breakdown on the dashboard shows your mix.",
            ],
            [
              { strong: "Are the emails being opened?" },
              " Low open rates on the sequence page point to deliverability. They do not point to the copy.",
            ],
            [
              { strong: "Is the brand voice set?" },
              " Emails written without a brand voice are more generic.",
            ],
          ],
        },
        { kind: "h3", text: "A customer says they did not receive an email" },
        {
          kind: "list",
          items: [
            "Check the timeline on the payment page. Confirm the step ran and is not still pending.",
            "Check whether the address is suppressed.",
            "Ask the customer to look in spam.",
            "Use Resend last email on the payment page to send it again.",
          ],
        },
        { kind: "h3", text: "Contact support" },
        {
          kind: "p",
          body: [
            "If none of this explains it, email ",
            { link: SUPPORT_EMAIL, to: `mailto:${SUPPORT_EMAIL}` },
            " from the address you sign in with, and include the Stripe invoice ID (",
            { code: "in_" },
            ") or payment ID (",
            { code: "pi_" },
            ") of the payment.",
          ],
        },
      ],
    },
  ],
};
