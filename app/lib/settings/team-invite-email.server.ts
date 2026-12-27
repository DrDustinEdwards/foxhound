import { escapeHtml } from "@dustinedwards/site-runtime/html";

import { processEmailJob } from "~/lib/email/dispatch";
import type { EmailJobResult } from "~/lib/email/dispatch";
import { redact } from "@dustinedwards/site-runtime/email";
import { recoveryFooterNote } from "~/lib/email/templates";
import type { EmailJob } from "~/lib/email/types";

import { errorMessage } from "@dustinedwards/site-runtime/log";

// The team invite is merchant mail: no unsubscribe, postal address or tracking.

const TEAM_INVITE_FROM_NAME = "Foxhound";
const TEAM_INVITE_SUBJECT = "You've been invited to join Foxhound";
const TEAM_INVITE_TEMPLATE = "team_invite";
const TEAM_NAME_FALLBACK = "a team";
const FOOTER_SENDER_FALLBACK = "Foxhound";

/** Pure. */
export function buildTeamInviteJob(input: {
  accountId: string;
  to: string;
  accountName: string | null | undefined;
  inviteUrl: string;
  /** Pending membership id: one invite, one email. */
  memberId: string;
  /** Cut, with the link, from any stored provider error. */
  token: string;
  senderName: string | null | undefined;
  year: number;
}): EmailJob {
  return {
    accountId: input.accountId,
    to: input.to,
    fromName: TEAM_INVITE_FROM_NAME,
    subject: TEAM_INVITE_SUBJECT,
    // Merchant's own text, and the body is read as HTML.
    bodyHtml: [
      `<p>You've been invited to join ${escapeHtml(input.accountName?.trim() || TEAM_NAME_FALLBACK)} on Foxhound.</p>`,
      `<p><a href="${escapeHtml(input.inviteUrl)}">Accept Invite</a></p>`,
      `<p><small>This invite expires in 7 days.</small></p>`,
    ].join("\n"),
    template: TEAM_INVITE_TEMPLATE,
    audience: "merchant",
    footerNote: recoveryFooterNote(input.senderName?.trim() || FOOTER_SENDER_FALLBACK, input.year),
    liveSendGate: "skip",
    // EmailAudience "merchant".
    unsubscribeToken: "",
    physicalAddress: "",
    idempotencyKey: `team-invite:${input.memberId}`,
    cronRunId: null,
    // A working invite until accepted or expired, so it never reaches email_sends.error.
    redact: [input.inviteUrl, input.token],
  };
}

/** Never throws: the invite is already written and the merchant still has its link. */
export async function sendTeamInviteEmail(
  env: Env,
  input: Parameters<typeof buildTeamInviteJob>[0],
): Promise<EmailJobResult> {
  const job = buildTeamInviteJob(input);
  try {
    return await processEmailJob(env, job);
  } catch (err) {
    return {
      status: "failed",
      providerMessageId: null,
      error: redact(errorMessage(err), job.redact),
      retryable: false,
    };
  }
}

/** Null when it went. */
export function teamInviteEmailNotice(status: EmailJobResult["status"]): string | null {
  if (status === "sent") return null;
  if (status === "suppressed") {
    return "That address is on the do-not-email list, so the invite was not emailed. Share the link instead.";
  }
  return "Could not send the invite email. Share the link instead.";
}
