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
  /** For the copy's voice, with a readable fallback ("your subscription"). Not the From header: see senderName. */
  merchantName: string;
  /** The raw `sender_name`, for the From header only, so merchantName's fallback never leaks into it. */
  senderName: string | null;
  /** For Reply-To only; unset means a reply goes to the From. */
  replyTo?: string | null;
  /** The connection's own verified sending address, when it has one. */
  sendFrom?: string | null;
  /** The merchant's own card page, opened instead of /p/:token when this payment's customer is asked for a
   *  card. The other kinds are finished on Stripe's pages. */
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
/** Distinct so the fallback rate is queryable off email_sends. */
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
    // templates.ts places these in the HTML part only.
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

/** A suppressed recipient is a terminal success. */
export function sendResultToAttempt(result: EmailJobResult): SendAttempt {
  // `duplicate` is ok: the claim for this key is taken. Reporting failure would retry with a fresh key and send
  // the very email the claim prevents.
  if (result.status === "sent" || result.status === "suppressed" || result.status === "duplicate") {
    return { ok: true };
  }
  return { ok: false, permanent: false, error: result.error ?? "send failed" };
}

/** The state transition plus the resolved copy, cached on the step so a backoff retry reuses it. */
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

/** Exported so the merchant context is testable without ANTHROPIC_API_KEY. */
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
  /** The recipient was suppressed and no mail left. Still a terminal success, but a manual "Trigger next step
   *  now" must report it; the cron ignores this. */
  suppressed: boolean;
  /** Other payments' steps this email replaced, so a run that had already chosen one does not send it. */
  coveredStepIds: string[];
}

/** The setup page also shows a first email with this. */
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
 * Falls back to the template when generation fails or fails the quality gate (regenerating would likely re-fail
 * and double latency in the 5-minute tick): a model outage must not halt recovery. The gate runs before
 * applyCustomBody: a merchant's own body is not policed. Send failures keep their backoff.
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
    // Not a step failure; the fallback is visible through email_sends.template.
    return {
      copy: templateCopyFor(ctx, updateUrl, plan.customBody),
      usedTemplate: true,
      templateReason: "generation_failed",
    };
  }

  // Dunning bodies are the only ungrounded AI output with no other backstop.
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
 * No dunning email leaves without its update link. Fresh copy must link this send's URL exactly; copy read back
 * from the step row may carry a still-live link from an earlier attempt (a token carries its issue time, so it
 * never matches byte for byte). Failing copy is replaced by the bare template; if that does not link, throw.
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

/** A signing or send failure is transient, so the sweep continues. */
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
  // Skipped before any AI copy is paid for; not a send failure, so no backoff or alert. With both switches off
  // the account's own is the reason given: it is the wider one.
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
  let mailedNow = false;
  let others: AlsoDuePayment[] = [];
  try {
    const urls = await buildEngagementUrls(env, ctx, baseUrl);
    // The template needs the same click-tracked CTA.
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
    // A card is given once for all the invoices Stripe charges itself (cron/new-card.ts), so those need no link.
    const lines = await Promise.all(
      others.map(async (other) => ({
        ...other,
        payUrl:
          other.kind === KIND_INVOICE && (ctx.kind ?? KIND_INVOICE) === KIND_INVOICE
            ? null
            : await clickTrackedPayUrl(env, ctx, baseUrl, other),
      })),
    );
    // Only the mail carries the list: a later attempt or resend must not name a payment settled since.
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
    mailedNow = sendResult.status === "sent";
    attempt = sendResultToAttempt(sendResult);
  } catch (err) {
    // Transient for this step only; it must not halt the sweep.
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
  // After the step is persisted; a Slack failure cannot unwind the send.
  if (mailedNow) {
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
