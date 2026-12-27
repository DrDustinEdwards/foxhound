import { appOrigin } from "~/lib/app-origin";
import { getDb } from "~/db";
import { processEmailJob } from "~/lib/email/dispatch";
import type { EmailJobResult } from "~/lib/email/dispatch";
import type { EmailJob } from "~/lib/email/types";
import { buildTemplateEmail } from "~/lib/recovery/email-template";
import { getPrimarySenderConnection } from "~/lib/settings/queries.server";

// The /settings/email preview: a real send of the first recovery email from the template, with a PREVIEW banner.
// No unsubscribe, postal address, tracking, retry, card-update token or tracked click.

const SAMPLE_AMOUNT_FORMATTED = "$99.00";
const SAMPLE_PURCHASE = "Pro Plan";
const SAMPLE_DECLINE_CATEGORY = "soft";
const SAMPLE_CUSTOMER_NAME = "Alex";
const SAMPLE_STEP = "email_day1";
const TEST_EMAIL_TEMPLATE = "settings_test";
const TEST_EMAIL_SUBJECT_PREFIX = "[PREVIEW] ";
const TEST_EMAIL_BANNER = "PREVIEW: This is a sample recovery email.";
const TEST_EMAIL_FOOTER =
  "This is a preview email sent from Foxhound. Your real recovery emails will look like this.";

function buildTestEmailCopy(
  senderName: string | null,
  baseUrl: string,
): { subject: string; bodyHtml: string; footerNote: string } {
  const copy = buildTemplateEmail({
    merchantName: senderName ?? "your subscription",
    declineCategory: SAMPLE_DECLINE_CATEGORY,
    amountFormatted: SAMPLE_AMOUNT_FORMATTED,
    purchase: SAMPLE_PURCHASE,
    updateUrl: `${baseUrl}/settings/email`,
    stepType: SAMPLE_STEP,
    customerName: SAMPLE_CUSTOMER_NAME,
    senderName,
  });
  return {
    subject: `${TEST_EMAIL_SUBJECT_PREFIX}${copy.subject}`,
    bodyHtml: `<h1>${TEST_EMAIL_BANNER}</h1>\n${copy.bodyHtml}`,
    footerNote: TEST_EMAIL_FOOTER,
  };
}

/** Pure. */
export function buildTestEmailJob(input: {
  accountId: string;
  to: string;
  senderName: string | null;
  replyTo: string | null;
  sendFrom: string | null;
  baseUrl: string;
  template: string;
  idempotencyKey: string;
}): EmailJob {
  return {
    accountId: input.accountId,
    to: input.to,
    // The merchant sees the From and Reply-To their customers will see.
    fromName: input.senderName,
    replyTo: input.replyTo,
    sendFrom: input.sendFrom,
    ...buildTestEmailCopy(input.senderName, input.baseUrl),
    template: input.template,
    audience: "preview",
    unsubscribeToken: "",
    physicalAddress: "",
    idempotencyKey: input.idempotencyKey,
    cronRunId: null,
  };
}

interface SendTestEmailResult {
  /** A named outcome, never null: sent, suppressed or failed. */
  result: EmailJobResult;
  sentTo: string;
}

/** `to` is the SESSION user's email, never a form field, so this cannot be pointed at a third party. */
export async function sendTestEmail(
  env: Env,
  accountId: string,
  recipientEmail: string,
): Promise<SendTestEmailResult> {
  const db = getDb(env);
  const connection = await getPrimarySenderConnection(db, accountId);

  const job = buildTestEmailJob({
    accountId,
    to: recipientEmail,
    senderName: connection?.senderName ?? null,
    replyTo: connection?.replyToEmail ?? null,
    sendFrom: connection?.sendFrom ?? null,
    baseUrl: appOrigin(env),
    template: TEST_EMAIL_TEMPLATE,
    idempotencyKey: `settings-test:${accountId}:${crypto.randomUUID()}`,
  });

  const result = await processEmailJob(env, job);
  return { result, sentTo: recipientEmail };
}
