import { accounts } from "~/db";
import { recoveryFooterNote, type EmailNotice } from "~/lib/email/templates";

import {
  RECOVERY_NOTIFY_FROM_NAME,
  formatNotifyAmount,
  sendMerchantNotice,
  type RecoveryNotificationOutcome,
} from "./merchant-notification.server";

// A sequence that ends by recovery gets the recovery notice, never this one.

const SEQUENCE_COMPLETE_TEMPLATE = "merchant_sequence_complete";

export interface SequenceCompleteContext {
  accountId: string;
  failedPaymentId: string;
}

function sequenceCompleteSubject(data: {
  amountCents: number;
  currency: string;
  customerLabel: string;
}): string {
  return `Recovery sequence ended: ${formatNotifyAmount(data.amountCents, data.currency)} from ${data.customerLabel} was not recovered`;
}

function sequenceCompleteBody(data: {
  amountCents: number;
  currency: string;
  customerLabel: string;
  paymentUrl: string;
}): EmailNotice {
  const amount = formatNotifyAmount(data.amountCents, data.currency);
  return {
    title: "Recovery sequence complete.",
    body: [
      `The recovery sequence for ${data.customerLabel} (${amount}) has ended without a ` +
        `successful payment. You may want to manually reach out or write off this balance.`,
    ],
    action: { label: "View payment", url: data.paymentUrl },
  };
}

export function sequenceCompleteContent(
  data: { amountCents: number; currency: string; customerLabel: string },
  paymentUrl: string,
  now: Date,
): { fromName: string; subject: string; notice: EmailNotice; footerNote: string } {
  return {
    fromName: RECOVERY_NOTIFY_FROM_NAME,
    subject: sequenceCompleteSubject(data),
    notice: sequenceCompleteBody({ ...data, paymentUrl }),
    footerNote: recoveryFooterNote(RECOVERY_NOTIFY_FROM_NAME, now.getUTCFullYear()),
  };
}

/** NEVER THROWS. */
export function sendSequenceCompleteNotification(
  env: Env,
  ctx: SequenceCompleteContext,
): Promise<RecoveryNotificationOutcome> {
  return sendMerchantNotice(env, ctx, {
    label: "sequence-complete",
    template: SEQUENCE_COMPLETE_TEMPLATE,
    idempotencyPrefix: "sequence-complete",
    enabled: accounts.sequenceCompleteNotificationsEnabled,
    content: sequenceCompleteContent,
  });
}
