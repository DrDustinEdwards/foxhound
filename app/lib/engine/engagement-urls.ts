import { signCardUpdateToken } from "~/lib/card-update/token";
import {
  CARD_UPDATE_PATH,
  ENGAGEMENT_CLICK_PATH,
  ENGAGEMENT_HONEYPOT_PATH,
  ENGAGEMENT_OPEN_PATH,
} from "~/lib/email/constants";
import { signEngagementToken } from "~/lib/engagement/token";
import { KIND_INVOICE } from "~/lib/recovery/payment-kind";

import type { EmailStepContext } from "./execute-step";

type LinkContext = Pick<
  EmailStepContext,
  "stepId" | "accountId" | "failedPaymentId" | "kind" | "updatePageUrl"
>;

/** The first-party tracking URLs for a recovery send. The link to where the payment is settled is wrapped in a
 *  click-redirect, so a click is the billable email_engaged signal. */
interface EngagementUrls {
  clickTrackedUpdateUrl: string;
  openUrl: string;
  honeypotUrl: string;
}

/** The merchant's own card page, when they set one and this payment is settled by a new card. */
export function cardPageFor(ctx: LinkContext, kind = ctx.kind ?? KIND_INVOICE): string | null {
  return kind === KIND_INVOICE ? (ctx.updatePageUrl ?? null) : null;
}

/** This email's click link to where one payment is settled. The click is this step's, whichever payment it opens. */
export async function clickTrackedPayUrl(
  env: Env,
  ctx: LinkContext,
  baseUrl: string,
  payment: { failedPaymentId: string; kind?: string },
): Promise<string> {
  const url =
    cardPageFor(ctx, payment.kind) ??
    `${baseUrl}${CARD_UPDATE_PATH}/${await signCardUpdateToken(env, {
      failedPaymentId: payment.failedPaymentId,
      accountId: ctx.accountId,
    })}`;
  const token = await signEngagementToken(env, {
    stepId: ctx.stepId,
    accountId: ctx.accountId,
    kind: "click",
    url,
  });
  return `${baseUrl}${ENGAGEMENT_CLICK_PATH}/${token}`;
}

export async function buildEngagementUrls(
  env: Env,
  ctx: LinkContext,
  baseUrl: string,
): Promise<EngagementUrls> {
  const openToken = await signEngagementToken(env, {
    stepId: ctx.stepId,
    accountId: ctx.accountId,
    kind: "open",
  });
  const honeypotToken = await signEngagementToken(env, {
    stepId: ctx.stepId,
    accountId: ctx.accountId,
    kind: "honeypot",
  });
  return {
    clickTrackedUpdateUrl: await clickTrackedPayUrl(env, ctx, baseUrl, ctx),
    openUrl: `${baseUrl}${ENGAGEMENT_OPEN_PATH}/${openToken}`,
    honeypotUrl: `${baseUrl}${ENGAGEMENT_HONEYPOT_PATH}/${honeypotToken}`,
  };
}
