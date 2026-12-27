import { appOrigin } from "~/lib/app-origin";
import { BUSINESS_ADDRESS } from "@dustinedwards/site-runtime/business";
import { type Db, getDb } from "~/db";
import { processEmailJob, type EmailJobResult } from "~/lib/email/dispatch";
import { recoveryFooterNote } from "~/lib/email/templates";
import type { EmailJob } from "~/lib/email/types";
import { signUnsubscribeToken } from "~/lib/email/unsubscribe-token";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import {
  applyCustomBody,
  generateDunningEmail,
  passesQualityGate,
  purchaseForEmail,
  resolveContentPlan,
  threatensAccess,
  type CachedStepContent,
  type EmailCopy,
  type GenerateEmailInput,
} from "~/lib/recovery/email-generation";
import { KIND_INVOICE } from "~/lib/recovery/payment-kind";
import { buildTemplateEmail, type TemplateEmailInput } from "~/lib/recovery/email-template";
import { linksTo, storedCopyCarriesRecoveryLink } from "~/lib/recovery/update-link";
import {
  EMAIL_SKIPPED_ONE_TIME_OFF,
  EMAIL_SKIPPED_SENDS_OFF,
  type StepStatePatch,
} from "~/lib/recovery/step-state";
import {
  type AlsoDuePayment,
  buildCarriedRecords,
  loadAlsoDue,
  withAlsoDue,
} from "~/lib/cron/due-together";
import type { DueTogetherKey } from "~/lib/cron/due-steps";
import { alertEmailFailed } from "~/lib/cron/alerts.server";
import { buildEngagementUrls, cardPageFor, clickTrackedPayUrl } from "./engagement-urls";
import {
  decideEmailStep,
  notifySlack,
  type SendAttempt,
  updateUnexecutedStep,
} from "./step-runner";

export interface EmailStepContext {
  /** failed_payments.kind; absent is an invoice Stripe charges itself. */
  kind?: string;
  /** Finds the customer's other payments due, to ask for them in this email; null asks for this one alone. */
  dueTogether?: DueTogetherKey | null;
  /** The cron run executing this step, stamped on email_sends; null for request-thread callers (manual actions, tests). */
  cronRunId?: string | null;
  stepId: string;
  accountId: string;
  failedPaymentId: string;
  stepType: string;
  attemptCount: number;
  declineCategory: string;
  liveSendsEnabled: boolean;
  /** The failure's date, when the payment is older than this email's usual words say (schedule.ts unpaidSince). */
  unpaidSince?: Date | null;
  /** A one-time payment's email on an account whose one-time payment emails are off. */
  oneTimeEmailsOff?: boolean;
  customerEmail: string;
  /** failed_payments.customer_name, raw; templates greet with it, falling back to "there". */
  customerName?: string | null;
  amountCents: number;
  currency: string;
  /** failed_payments.plan_name, raw: what the payment was for. */
  purchase?: string | null;
  /** Merchant name for the copy's voice, with a readable fallback ("your subscription"). NOT the From header: see senderName. */
  merchantName: string;
  /** The merchant's configured `sender_name`, raw, for the From header only. Kept separate from merchantName
   *  so the copy fallback never leaks into the From header. */
  senderName: string | null;
  /** The connection's `reply_to_email`, raw, for Reply-To only; unset means a reply goes to the From. */
  replyTo?: string | null;
  /** The connection's own verified sending address, when it has one. */
  sendFrom?: string | null;
  /** The merchant's own page for changing a card, which the link opens instead of /p/:token when this payment's
   *  customer is asked for a card. The other kinds are finished on Stripe's pages for that one payment. */
  updatePageUrl?: string | null;
  voiceDescription?: string | null;
  /** Merchant-context fields carried to the generation prompt. */
  merchantIndustry?: string | null;
  primaryCustomerType?: string | null;
  merchantMrrCents?: number | null;
  /** The account's currency, which merchantMrrCents is in. */
  merchantMrrCurrency?: string | null;
  /** Per-category voices; `declineCategory` selects among them. */
  brandVoiceSoft?: string | null;
  brandVoiceExpired?: string | null;
  brandVoiceNetwork?: string | null;
  brandVoiceFraud?: string | null;
  voiceSamples?: readonly string[];
  cached: CachedStepContent;
}

const TEMPLATE_LABEL_GENERATED = "recovery_dunning";
/** email_sends.template label for a template-fallback send; distinct so the fallback rate is queryable off email_sends. */
export const TEMPLATE_LABEL_FALLBACK = "recovery_dunning_template";

export function buildRecoveryEmailJob(
  ctx: EmailStepContext,
  copy: EmailCopy,
  extras: {
    unsubscribeToken: string;
    physicalAddress: string;
    openUrl: string;
    honeypotUrl: string;
    usedTemplate?: boolean;
    now?: Date;
  },
): EmailJob {
  return {
    accountId: ctx.accountId,
    recoveryStepId: ctx.stepId,
    to: ctx.customerEmail,
    fromName: ctx.senderName,
    replyTo: ctx.replyTo ?? null,
    sendFrom: ctx.sendFrom ?? null,
    subject: copy.subject,
    bodyHtml: copy.bodyHtml,
    // Pixel and trap travel beside the body; templates.ts places them in the HTML part only.
    tracking: { openUrl: extras.openUrl, honeypotUrl: extras.honeypotUrl },
    template: extras.usedTemplate ? TEMPLATE_LABEL_FALLBACK : TEMPLATE_LABEL_GENERATED,
    unsubscribeToken: extras.unsubscribeToken,
    physicalAddress: extras.physicalAddress,
    footerNote: recoveryFooterNote(ctx.senderName, (extras.now ?? new Date()).getUTCFullYear()),
    // Stable per attempt: a backoff retry is a new attempt.
    idempotencyKey: `${ctx.stepId}:${ctx.attemptCount}`,
    cronRunId: ctx.cronRunId ?? null,
  };
}

/** Map a dispatch result to the SendAttempt the email decider reads. A suppressed recipient is a terminal success. */
export function sendResultToAttempt(result: EmailJobResult): SendAttempt {
  // `duplicate` is ok: the claim was already taken for this key, so the mail is accounted for. Reporting it
  // as a failure would retry with a fresh key (`stepId:attemptCount`) and send the very email the claim prevents.
  if (result.status === "sent" || result.status === "suppressed" || result.status === "duplicate") {
    return { ok: true };
  }
  return { ok: false, permanent: false, error: result.error ?? "send failed" };
}

/** The claim-on-write email-step patch: the state transition, plus the resolved copy cached onto ai_subject/ai_body_html so a backoff retry reuses it. A step in backoff has executed_at NULL, so its transition lands. */
export function buildEmailStepPatch(
  db: Db,
  stepId: string,
  patch: StepStatePatch,
  cache?: EmailCopy,
) {
  return updateUnexecutedStep(db, stepId, {
    ...patch,
    ...(cache ? { aiSubject: cache.subject, aiBodyHtml: cache.bodyHtml } : {}),
  });
}

interface CarriedPayments {
  accountId: string;
  payments: readonly AlsoDuePayment[];
  at: Date;
}

export interface EmailStepDeps {
  send: (env: Env, job: EmailJob) => Promise<EmailJobResult>;
  persistPatch: (
    env: Env,
    stepId: string,
    patch: StepStatePatch,
    cache?: EmailCopy,
    /** The payments this email also asked for, recorded with it. */
    carried?: CarriedPayments,
  ) => Promise<void>;
  alsoDue: typeof loadAlsoDue;
  generate: (env: Env, updateUrl: string, ctx: EmailStepContext) => Promise<EmailCopy>;
}

async function defaultPersistEmailPatch(
  env: Env,
  stepId: string,
  patch: StepStatePatch,
  cache?: EmailCopy,
  carried?: CarriedPayments,
): Promise<void> {
  const db = getDb(env);
  const records = carried
    ? buildCarriedRecords(
        db,
        { stepId, accountId: carried.accountId },
        carried.payments,
        carried.at,
      )
    : [];
  // Before the step's own patch: they land only while it is unexecuted.
  const own = buildEmailStepPatch(db, stepId, patch, cache);
  await db.batch(records.length > 0 ? ([...records, own] as unknown as [typeof own]) : [own]);
}

/** The generation input for one step. Pure and exported so the assembly where merchant context is
 *  attached is testable without ANTHROPIC_API_KEY. */
export function buildGenerateEmailInput(
  updateUrl: string,
  ctx: EmailStepContext,
): GenerateEmailInput {
  return {
    merchant: {
      merchantName: ctx.merchantName,
      voiceDescription: ctx.voiceDescription,
      industry: ctx.merchantIndustry,
      customerType: ctx.primaryCustomerType,
      mrrCents: ctx.merchantMrrCents,
      mrrCurrency: ctx.merchantMrrCurrency,
      voiceSoft: ctx.brandVoiceSoft,
      voiceExpired: ctx.brandVoiceExpired,
      voiceNetwork: ctx.brandVoiceNetwork,
      voiceFraud: ctx.brandVoiceFraud,
      voiceSamples: ctx.voiceSamples ?? [],
    },
    stepType: ctx.stepType,
    declineCategory: ctx.declineCategory,
    amountFormatted: formatMoney(ctx.amountCents, ctx.currency),
    purchase: purchaseForEmail(ctx.purchase),
    unpaidSince: ctx.unpaidSince,
    updateUrl,
  };
}

function defaultGenerate(env: Env, updateUrl: string, ctx: EmailStepContext): Promise<EmailCopy> {
  return generateDunningEmail(env, buildGenerateEmailInput(updateUrl, ctx), {
    source: "recovery_email",
    accountId: ctx.accountId,
    relatedId: ctx.failedPaymentId,
  });
}

export interface EmailStepResult {
  action: "email";
  sent: boolean;
  result: string | null;
  usedTemplate: boolean;
  templateReason: TemplateReason | null;
  /** True when the recipient was suppressed and no mail left. The step still lands as a terminal success,
   *  but a merchant pressing "Trigger next step now" needs "not emailed, unsubscribed" told apart from
   *  "emailed". Read-only: the cron ignores this field. */
  suppressed: boolean;
  /** Other payments' steps this email replaced, so a run that had already chosen one does not send it. */
  coveredStepIds: string[];
}

/** What this step's template is built from. The setup page shows a first email with it before any is sent. */
export function templateInputFor(ctx: EmailStepContext, updateUrl: string): TemplateEmailInput {
  return {
    merchantName: ctx.merchantName,
    declineCategory: ctx.declineCategory,
    amountFormatted: formatMoney(ctx.amountCents, ctx.currency),
    purchase: purchaseForEmail(ctx.purchase),
    updateUrl,
    stepType: ctx.stepType,
    unpaidSince: ctx.unpaidSince,
    customerName: ctx.customerName ?? null,
    senderName: ctx.senderName,
  };
}

/** Build the deterministic fallback for this step, honoring a merchant custom body. */
function templateCopyFor(
  ctx: EmailStepContext,
  updateUrl: string,
  customBody: string | null,
): EmailCopy {
  return applyCustomBody(buildTemplateEmail(templateInputFor(ctx, updateUrl)), customBody);
}

/** Why the deterministic template was used. `missing_update_link`: the copy did not link the update page. */
type TemplateReason = "generation_failed" | "quality_gate" | "missing_update_link";

type ResolvedCopy = {
  copy: EmailCopy;
  usedTemplate: boolean;
  templateReason: TemplateReason | null;
};

/**
 * Resolve the copy to send, falling back to the deterministic template when generation cannot produce
 * usable copy: a model outage must not halt recovery or reschedule on the send backoff, since a plain
 * template beats silence. Fallback triggers: generation threw, or the copy fails the brand-voice quality
 * gate (regenerating would likely re-fail, e.g. `timing_leak`, while doubling latency in the 5-minute
 * tick). The gate runs on generated copy before applyCustomBody: a merchant's own body is not policed.
 * Genuine send failures are not handled here and keep their backoff.
 */
async function resolveCopyForSend(
  env: Env,
  ctx: EmailStepContext,
  updateUrl: string,
  generate: EmailStepDeps["generate"],
): Promise<ResolvedCopy> {
  const plan = resolveContentPlan(ctx.cached);
  if (plan.source === "cache") {
    return { copy: plan.copy, usedTemplate: false, templateReason: null };
  }

  let generated: EmailCopy;
  try {
    generated = await generate(env, updateUrl, ctx);
  } catch {
    // Swallowed on purpose: the step is not failing, it is sending the template. The fallback is observable
    // through email_sends.template.
    return {
      copy: templateCopyFor(ctx, updateUrl, plan.customBody),
      usedTemplate: true,
      templateReason: "generation_failed",
    };
  }

  // The quality gate: dunning bodies are the only ungrounded AI output with no other backstop (disputes need
  // merchant approval, the narrative is merchant-read-only).
  if (!passesQualityGate(generated) || threatensAccess(generated)) {
    return {
      copy: templateCopyFor(ctx, updateUrl, plan.customBody),
      usedTemplate: true,
      templateReason: "quality_gate",
    };
  }

  return {
    copy: applyCustomBody(generated, plan.customBody),
    usedTemplate: false,
    templateReason: null,
  };
}

/**
 * No dunning email leaves without its update link (a body without it loses the recovery and the
 * billable click while the send succeeds). Fresh copy must link the URL minted for this send exactly;
 * copy read back from the step row may carry a link an earlier attempt minted for the same step that is
 * still live (a token carries its issue time, so a retry's link never matches byte for byte). Failing
 * copy is replaced by the BARE template without the custom body; if that ever fails to link, this
 * throws and nothing is sent.
 */
async function withUpdateLink(
  env: Env,
  ctx: EmailStepContext,
  baseUrl: string,
  updateUrl: string,
  resolved: ResolvedCopy,
): Promise<ResolvedCopy> {
  // The body came off the step row when a custom body exists or the plan sent cached copy.
  const fromStorage =
    ctx.cached.customBody != null || resolveContentPlan(ctx.cached).source === "cache";
  const carries = fromStorage
    ? await storedCopyCarriesRecoveryLink(env, resolved.copy.bodyHtml, {
        baseUrl,
        mintedUrl: updateUrl,
        stepId: ctx.stepId,
        accountId: ctx.accountId,
        failedPaymentId: ctx.failedPaymentId,
        updatePageUrl: cardPageFor(ctx),
      })
    : linksTo(resolved.copy.bodyHtml, updateUrl);
  if (carries) return resolved;

  const template = templateCopyFor(ctx, updateUrl, null);
  if (!linksTo(template.bodyHtml, updateUrl)) {
    throw new Error("update link missing from the template; not sending");
  }
  return { copy: template, usedTemplate: true, templateReason: "missing_update_link" };
}

/** Execute one email step: resolve content -> send via the one send module -> pure decision (with
 *  backoff) -> operational persist. A signing or send failure is a transient failure so the sweep continues. */
export async function executeEmailStep(
  env: Env,
  ctx: EmailStepContext,
  deps: Partial<EmailStepDeps> = {},
): Promise<EmailStepResult> {
  const send = deps.send ?? processEmailJob;
  const persistPatch = deps.persistPatch ?? defaultPersistEmailPatch;
  const generate = deps.generate ?? defaultGenerate;
  const alsoDue = deps.alsoDue ?? loadAlsoDue;

  const now = new Date();
  // Customer emails off: skipped before any AI copy is paid for; not a send failure, so no backoff and no alert.
  // With both switches off the account's own is the reason given: it is the wider one, and the one to turn on first.
  const skipped = !ctx.liveSendsEnabled
    ? EMAIL_SKIPPED_SENDS_OFF
    : ctx.oneTimeEmailsOff
      ? EMAIL_SKIPPED_ONE_TIME_OFF
      : null;
  if (skipped) {
    await persistPatch(env, ctx.stepId, {
      attemptCount: ctx.attemptCount,
      lastAttemptError: null,
      nextRetryAt: null,
      executedAt: now,
      result: skipped,
    });
    return {
      action: "email",
      sent: false,
      result: skipped,
      usedTemplate: false,
      templateReason: null,
      suppressed: false,
      coveredStepIds: [],
    };
  }
  const baseUrl = appOrigin(env);

  let attempt: SendAttempt;
  let resolvedCopy: EmailCopy | undefined;
  let usedTemplate = false;
  let templateReason: TemplateReason | null = null;
  let suppressed = false;
  let others: AlsoDuePayment[] = [];
  try {
    const urls = await buildEngagementUrls(env, ctx, baseUrl);
    // Token signing must succeed before either path: the template needs the same click-tracked CTA.
    const resolved = await withUpdateLink(
      env,
      ctx,
      baseUrl,
      urls.clickTrackedUpdateUrl,
      await resolveCopyForSend(env, ctx, urls.clickTrackedUpdateUrl, generate),
    );
    usedTemplate = resolved.usedTemplate;
    templateReason = resolved.templateReason;
    resolvedCopy = resolved.copy;
    const unsubscribeToken = await signUnsubscribeToken(env, {
      email: ctx.customerEmail,
      accountId: ctx.accountId,
    });
    others = ctx.dueTogether ? await alsoDue(env, ctx, ctx.dueTogether, now) : [];
    // A card is given once for all the invoices Stripe charges itself (cron/new-card.ts), so those need no link of
    // their own.
    const lines = await Promise.all(
      others.map(async (other) => ({
        ...other,
        payUrl:
          other.kind === KIND_INVOICE && (ctx.kind ?? KIND_INVOICE) === KIND_INVOICE
            ? null
            : await clickTrackedPayUrl(env, ctx, baseUrl, other),
      })),
    );
    // Only the mail carries the list. The step keeps the copy without it: a later attempt or a resend must not name a
    // payment that has been settled since.
    const mailed = {
      ...resolved.copy,
      bodyHtml: withAlsoDue(resolved.copy.bodyHtml, baseUrl, ctx, lines),
    };
    const job = buildRecoveryEmailJob(ctx, mailed, {
      unsubscribeToken,
      physicalAddress: BUSINESS_ADDRESS,
      honeypotUrl: urls.honeypotUrl,
      openUrl: urls.openUrl,
      usedTemplate,
      now,
    });
    const sendResult = await send(env, job);
    suppressed = sendResult.status === "suppressed";
    attempt = sendResultToAttempt(sendResult);
  } catch (err) {
    // Isolate: a signing or send throw is a transient failure for this step only; it must not halt the sweep.
    attempt = {
      ok: false,
      permanent: false,
      error: err instanceof Error ? err.message : "send error",
    };
  }

  const patch = decideEmailStep({ attemptCount: ctx.attemptCount }, attempt, now);
  // A suppressed address got no email, so nothing was asked for in it.
  const carried = attempt.ok && !suppressed ? others : [];
  await persistPatch(
    env,
    ctx.stepId,
    patch,
    resolvedCopy,
    carried.length > 0 ? { accountId: ctx.accountId, payments: carried, at: now } : undefined,
  );
  // Slack after the step is persisted, only on a successful send; a Slack failure cannot unwind the send.
  if (attempt.ok) {
    await notifySlack(env, ctx, { type: "email_sent", stepType: ctx.stepType });
  } else if (patch.result === "email_failed") {
    await alertEmailFailed(
      env,
      { accountId: ctx.accountId, stepId: ctx.stepId, attempts: patch.attemptCount },
      now,
    );
  }
  return {
    action: "email",
    sent: attempt.ok,
    result: patch.result,
    usedTemplate,
    templateReason,
    suppressed,
    coveredStepIds: carried.flatMap((other) => other.coversStepId ?? []),
  };
}
