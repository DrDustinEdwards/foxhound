import { appOrigin } from "~/lib/app-origin";
import {
  EMAIL_AUTH_SENDER_ADDRESS,
  EMAIL_FROM_ADDRESS,
  UNSUBSCRIBE_PATH,
} from "~/lib/email/constants";

import { sendEmail as send } from "@dustinedwards/site-runtime/email";
import type { Rendered } from "capsomer/email";

import { manageEmailSettingsLine, renderFoxhoundEmail } from "./templates";
import { SES_REFUSED, sesBinding, sesConfig } from "./ses";
import type { EmailAudience, OutboundEmailJob } from "./types";
import { isValidReplyToEmail } from "~/lib/settings/reply-to";

// The one send module: only this file touches the EMAIL binding, and only this file sends through Amazon SES, the
// delivery route for a merchant's own verified domain. Every message is rendered by templates.ts
// on Capsomer's email component (HTML and text parts from the same content). A refused URL Foxhound
// supplies itself throws from the render, before the binding, like the CAN-SPAM guards below.

const DEFAULT_FROM_NAME = "Support";

function fromDisplayName(name: string | null | undefined): string {
  const cleaned = (name ?? DEFAULT_FROM_NAME).replace(/["\r\n]/g, "").trim();
  return cleaned.length > 0 ? cleaned : DEFAULT_FROM_NAME;
}

/** Build the message from a job. Pure. A merchant-customer send must carry a postal address and a
 *  one-click unsubscribe; missing either throws, so a non-compliant send never reaches the binding. */
export function buildEmailMessage(
  job: OutboundEmailJob,
  baseUrl: string,
  fromAddress: string = EMAIL_FROM_ADDRESS,
): EmailSendMessage {
  // Fail closed: an absent audience is the customer case, so it gets the CAN-SPAM guard.
  const audience: EmailAudience = job.audience ?? "customer";

  // Merchant mail carries no postal footer or unsubscribe (see EmailAudience); the weekly digest takes both guards.
  let unsubUrl: string | null = null;
  if (audience === "customer" || audience === "digest") {
    if (!job.physicalAddress || !job.physicalAddress.trim()) {
      throw new Error("email blocked: missing CAN-SPAM physical address");
    }
    if (!job.unsubscribeToken || !job.unsubscribeToken.trim()) {
      throw new Error("email blocked: missing unsubscribe token");
    }
    unsubUrl = `${baseUrl}${UNSUBSCRIBE_PATH}/${encodeURIComponent(job.unsubscribeToken)}`;
  }

  const fromName = fromDisplayName(job.fromName);
  // Customer and digest mail: the note, the unsubscribe link, the postal address. Merchant: the note, then
  // "Manage email settings". Preview: the note only. No note on merchant or preview mail: no footer.
  const note = job.footerNote ? [job.footerNote] : [];
  const footer = unsubUrl
    ? [...note, { text: "Unsubscribe", url: unsubUrl }, job.physicalAddress]
    : note.length === 0
      ? undefined
      : audience === "merchant"
        ? [...note, manageEmailSettingsLine(baseUrl)]
        : note;
  const frame = {
    subject: job.subject,
    brandName: fromName,
    to: job.to,
    footer,
    tracking: job.tracking,
  };
  const rendered = renderFoxhoundEmail(
    job.notice
      ? { ...frame, notice: job.notice }
      : job.blocks
        ? { ...frame, blocks: job.blocks }
        : { ...frame, bodyHtml: job.bodyHtml },
  );
  const message: EmailSendMessage = {
    // Structured, so a name like "Acme (US)" reaches the binding as a name, never parsed as an address.
    from: { email: fromAddress, name: fromName },
    to: job.to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
  };
  // Reply-To only when the merchant saved exactly one bare address; anything else (a line break would be
  // header injection) is dropped before the binding.
  if (audience === "customer" || audience === "preview") {
    const replyTo = job.replyTo?.trim() ?? "";
    if (replyTo && isValidReplyToEmail(replyTo)) message.replyTo = replyTo;
  }
  if (unsubUrl) {
    message.headers = {
      "List-Unsubscribe": `<${unsubUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    };
  }
  return message;
}

/** The address the job's mail goes from: the merchant's own while SES is set up, else Foxhound's. Only customer mail and
 *  its previews carry a `sendFrom`; platform mail to a merchant is always Foxhound's. */
export function jobFromAddress(env: Env, job: OutboundEmailJob): string {
  const audience = job.audience ?? "customer";
  const own = audience === "customer" || audience === "preview" ? job.sendFrom : null;
  return own && sesConfig(env) ? own : EMAIL_FROM_ADDRESS;
}

/** Send one message: through Amazon SES from the merchant's own address when the job has one, else through the Email
 *  Service binding. Mail SES refuses (the domain's verification lapsed, the account is paused) goes out from
 *  Foxhound's address in the same call; a timeout or a 5xx does not, since SES may have sent it. Throws when not sent.
 *  Returns the message id, which bounce events carry (events.ts). */
export async function sendJobEmail(
  env: Env,
  job: OutboundEmailJob,
): Promise<{ providerMessageId: string | null }> {
  if (!env.EMAIL) {
    throw new Error("EMAIL binding is not configured");
  }
  const baseUrl = appOrigin(env);
  const ses = sesConfig(env);
  const from = jobFromAddress(env, job);
  if (ses && from !== EMAIL_FROM_ADDRESS) {
    const own = await send(sesBinding(ses), buildEmailMessage(job, baseUrl, from), {
      secrets: job.redact,
    });
    if (own.sent) return { providerMessageId: own.messageId };
    if (own.code !== SES_REFUSED) throw new Error(own.error);
  }
  const sent = await send(env.EMAIL, buildEmailMessage(job, baseUrl), { secrets: job.redact });
  if (!sent.sent) throw new Error(sent.error);
  return { providerMessageId: sent.messageId };
}

/** Send transactional platform mail (auth, cron alerts) through the same binding seam. Not commercial,
 *  so no unsubscribe or postal footer. Throws if the binding is unconfigured. */
export async function sendTransactionalEmail(
  env: Env,
  message: { to: string; subject: string; bodyHtml: string },
): Promise<{ providerMessageId: string | null }> {
  const rendered = renderTransactional(message);
  const sent = await sendThroughAuthSender(env, { to: message.to, rendered });
  if (sent.status === "sent") return { providerMessageId: sent.providerMessageId };
  throw new Error(sent.error ?? "EMAIL binding is not configured");
}

function renderTransactional(message: { to: string; subject: string; bodyHtml: string }): Rendered {
  return renderFoxhoundEmail({
    subject: message.subject,
    bodyHtml: message.bodyHtml,
    brandName: "Foxhound",
    to: message.to,
  });
}

function authSenderMessage(to: string, rendered: Rendered): EmailSendMessage {
  return {
    from: { email: EMAIL_AUTH_SENDER_ADDRESS, name: "Foxhound" },
    to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
  };
}

export function buildTransactionalMessage(message: {
  to: string;
  subject: string;
  bodyHtml: string;
}): EmailSendMessage {
  return authSenderMessage(message.to, renderTransactional(message));
}

export function buildRenderedTransactionalMessage(message: {
  to: string;
  rendered: Rendered;
}): EmailSendMessage {
  return authSenderMessage(message.to, message.rendered);
}

/** The one place transactional mail meets env.EMAIL. Never throws; `secrets` and the recipient are cut out of a refusal's error. */
async function sendThroughAuthSender(
  env: Env,
  message: { to: string; rendered: Rendered; secrets?: string[] },
): Promise<TransactionalSendOutcome> {
  if (!env.EMAIL) return { status: "failed", reason: "email_binding_missing", error: null };
  const sent = await send(env.EMAIL, authSenderMessage(message.to, message.rendered), {
    secrets: message.secrets,
  });
  if (sent.sent) return { status: "sent", providerMessageId: sent.messageId };
  return { status: "failed", reason: "provider_error", error: sent.error };
}

/** What a transactional send that does not throw returns; `reason` says which refusal. */
export type TransactionalSendOutcome =
  | { status: "sent"; providerMessageId: string | null }
  | { status: "failed"; reason: "email_binding_missing" | "provider_error"; error: string | null };

/** Send already-rendered transactional mail (the password reset) through the same seam. Never throws:
 *  a refusal comes back named, with every `redact` string cut out of the error. */
export async function sendRenderedTransactionalEmail(
  env: Env,
  message: { to: string; rendered: Rendered; redact?: string[] },
): Promise<TransactionalSendOutcome> {
  return sendThroughAuthSender(env, {
    to: message.to,
    rendered: message.rendered,
    secrets: message.redact,
  });
}
