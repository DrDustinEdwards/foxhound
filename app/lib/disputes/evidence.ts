import { dayKey } from "@dustinedwards/site-runtime/time";
import { errorMessage } from "@dustinedwards/site-runtime/log";
import { UNTRUSTED_DATA_RULE, untrusted } from "@dustinedwards/site-runtime/anthropic";

import { askStructured, REWRITE, type AiCallMeter } from "~/lib/ai/client";
import { PLAIN_WRITING_PROMPT, retryStockPhrasing } from "~/lib/ai/plain-writing";
import { formatMoneyShort } from "@dustinedwards/site-runtime/money";

import { MODEL_RECOVERY_EMAIL } from "~/lib/constants";
import type { EvidenceField } from "~/lib/disputes/stripe-dispute";
import type { DisputeContext } from "~/lib/disputes/triage";
import { formatStepType } from "~/lib/recovery/labels";
import { isEmailStep } from "~/lib/recovery/schedule";
import { sanitizeCopy } from "~/lib/recovery/email-generation";

// AI dispute-evidence drafting. This is the liability core: evidence must be grounded ONLY in real records, never fabricated.

interface CommunicationRecord {
  stepType: string;
  sentAt: Date;
  openedAt: Date | null;
  clickedAt: Date | null;
}

export interface EvidenceFacts {
  productName: string | null;
  /**
   * The merchant's own description of what they sell, from /settings/disputes.
   * A fact the merchant stated, not one Foxhound inferred.
   */
  merchantProductDescription?: string | null;
  serviceDate: Date | null;
  communications: CommunicationRecord[];
  /** What Stripe itself records about the disputed charge and its customer, read at intake. */
  stripe?: StripeChargeFacts;
}

interface StripeChargeFacts {
  chargeDate: Date | null;
  /** The customer's other successful charges, and their total in the disputed charge's currency. */
  priorChargesCount: number;
  priorChargesTotalCents: number;
  currency: string;
  subscription: { status: string; startDate: string | null; canceledAt: string | null } | null;
  /** Stripe's card checks, as Stripe reported them: "pass", "fail", "unavailable", or null. */
  cvcCheck: string | null;
  threeDSecure: string | null;
}

/** The facts with what Stripe records about the charge added, and what it bought and its date where no recovery gave
 *  them. Pure. */
export function withStripeFacts(
  facts: EvidenceFacts,
  context: DisputeContext,
  currency: string,
): EvidenceFacts {
  const sub = context.subscriptionJson;
  return {
    ...facts,
    productName: facts.productName ?? context.purchase,
    serviceDate: facts.serviceDate ?? context.serviceDate,
    stripe: {
      chargeDate: context.serviceDate,
      priorChargesCount: context.priorChargesCount,
      priorChargesTotalCents: context.priorChargesTotal,
      currency,
      subscription: sub
        ? { status: sub.status, startDate: sub.start_date, canceledAt: sub.canceled_at }
        : null,
      cvcCheck: context.cvvResult,
      threeDSecure: context.threeDSecure,
    },
  };
}

export interface FailedPaymentFacts {
  planName: string | null;
  subscriptionStart: Date | null;
  detectedAt: Date;
}

export interface RecoveryStepFacts {
  stepType: string;
  executedAt: Date | null;
  result: string | null;
  openedAt: Date | null;
  clickedAt: Date | null;
  /** Set when the click was a scanner's or the honeypot's, not the customer's. */
  clickSuspectReason: string | null;
}

/**
 * Assemble grounding facts from real records only: the failed payment this
 * charge recovered from (if any) and the recovery_steps that were actually
 * executed. Pure. No record, no fact: a dispute on a charge with no matching
 * recovery yields an empty EvidenceFacts. A communication is an email that went
 * out for this payment, never a retry or an email that was skipped, failed or
 * covered by another payment's. A suspect click is no click, as in
 * billing and attribution.
 */
export function buildEvidenceFacts(
  failedPayment: FailedPaymentFacts | null,
  steps: RecoveryStepFacts[],
  merchantProductDescription: string | null = null,
): EvidenceFacts {
  return {
    ...(merchantProductDescription ? { merchantProductDescription } : {}),
    productName: failedPayment?.planName ?? null,
    serviceDate: failedPayment?.subscriptionStart ?? failedPayment?.detectedAt ?? null,
    communications: steps
      .filter((s): s is RecoveryStepFacts & { executedAt: Date } => s.executedAt != null)
      .filter((s) => isEmailStep(s.stepType) && s.result?.startsWith("email_sent"))
      .map((s) => ({
        stepType: s.stepType,
        sentAt: s.executedAt,
        openedAt: s.openedAt,
        clickedAt: s.clickSuspectReason ? null : s.clickedAt,
      })),
  };
}

export function hasGroundingFacts(facts: EvidenceFacts): boolean {
  return (
    facts.productName != null ||
    facts.merchantProductDescription != null ||
    facts.serviceDate != null ||
    facts.communications.length > 0 ||
    facts.stripe?.chargeDate != null
  );
}

/**
 * Deterministic (non-AI) evidence text built directly from real records. This
 * is never phrased by the model, so it cannot be embellished or invented.
 */
function formatCommunicationLog(communications: CommunicationRecord[]): string | null {
  if (communications.length === 0) return null;
  const lines = communications.map((c) => {
    const parts = [`${formatStepType(c.stepType)} sent ${dayKey(c.sentAt, "UTC")}`];
    if (c.openedAt) parts.push(`opened ${dayKey(c.openedAt, "UTC")}`);
    if (c.clickedAt) parts.push(`clicked ${dayKey(c.clickedAt, "UTC")}`);
    return parts.join(", ");
  });
  return lines.join("\n");
}

const OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    uncategorizedText: { type: "string" },
  },
  required: ["uncategorizedText"],
} as const;

function buildSystemPrompt(): string {
  return [
    "You write a short factual summary for a Stripe dispute evidence submission.",
    "You may state ONLY the facts given to you below. Never invent a date, an",
    "amount, an event, or any detail that is not explicitly provided. If the",
    "facts are sparse, write a short, honest summary using just what is given.",
    PLAIN_WRITING_PROMPT,
    UNTRUSTED_DATA_RULE,
  ].join("\n");
}

function buildUserPrompt(facts: EvidenceFacts): string {
  const lines = ["Known facts about this transaction and customer contact:"];
  if (facts.merchantProductDescription) {
    lines.push(
      `Product description (stated by the merchant): ${untrusted("product_description", facts.merchantProductDescription)}`,
    );
  }
  if (facts.productName) lines.push(`Product/plan: ${untrusted("plan_name", facts.productName)}`);
  if (facts.serviceDate) lines.push(`Service date: ${dayKey(facts.serviceDate, "UTC")}`);
  const log = formatCommunicationLog(facts.communications);
  if (log) lines.push(`Customer communication log:\n${log}`);
  const s = facts.stripe;
  if (s) {
    if (s.chargeDate) lines.push(`Disputed charge made: ${dayKey(s.chargeDate, "UTC")}`);
    lines.push(
      s.priorChargesCount > 0
        ? `Earlier successful payments by this customer: ${s.priorChargesCount}, totaling ${formatMoneyShort(s.priorChargesTotalCents, s.currency)}`
        : "Earlier successful payments by this customer: none",
    );
    if (s.subscription) {
      const parts = [`status ${s.subscription.status}`];
      if (s.subscription.startDate) parts.push(`started ${s.subscription.startDate.slice(0, 10)}`);
      if (s.subscription.canceledAt)
        parts.push(`canceled ${s.subscription.canceledAt.slice(0, 10)}`);
      lines.push(`Subscription this payment was for: ${parts.join(", ")}`);
    }
    if (s.cvcCheck) lines.push(`Card security code check: ${s.cvcCheck}`);
    if (s.threeDSecure) lines.push(`3D Secure result: ${s.threeDSecure}`);
  }
  lines.push(
    "Summarize only the facts above in a few sentences for a dispute evidence submission.",
  );
  return lines.join("\n\n");
}

/**
 * Draft the dispute evidence package, grounded only in real records. With no grounding facts at all this returns [] WITHOUT calling the model (not merely a prompt instruction). The deterministic fields (product_description, service_date, customer_communication) are read straight off the facts, never phrased by the model.
 */
export async function draftDisputeEvidence(
  env: Env,
  facts: EvidenceFacts,
  meter: AiCallMeter,
): Promise<EvidenceField[]> {
  if (!hasGroundingFacts(facts)) return [];

  const fields: EvidenceField[] = [];
  // What this payment bought, then what the merchant says of everything they sell.
  const productDescription = [facts.productName, facts.merchantProductDescription]
    .filter(Boolean)
    .join("\n");
  if (productDescription) {
    fields.push({ fieldName: "product_description", fieldValue: productDescription });
  }
  if (facts.serviceDate) {
    fields.push({
      fieldName: "service_date",
      fieldValue: dayKey(facts.serviceDate, "UTC"),
    });
  }
  const log = formatCommunicationLog(facts.communications);
  if (log) fields.push({ fieldName: "customer_communication", fieldValue: log });

  if (!env.ANTHROPIC_API_KEY) return fields;

  // A failed call or rewrite never blocks intake: the deterministic fields
  // above still land. It is logged by kind (the shared caller logs the call).
  const call = async (instruction = ""): Promise<string> => {
    const result = await askStructured<{ uncategorizedText: string }>(
      env,
      meter,
      {
        model: MODEL_RECOVERY_EMAIL,
        // The model always thinks, and thinking counts toward this cap.
        max_tokens: 4000,
        output_config: { effort: "low" },
        system: buildSystemPrompt(),
        messages: [{ role: "user", content: buildUserPrompt(facts) + instruction }],
      },
      OUTPUT_SCHEMA,
      instruction ? REWRITE : {},
    );
    if (!result.ok) throw new Error(`dispute evidence drafting failed: ${result.kind}`);
    return sanitizeCopy(String(result.value.uncategorizedText ?? ""));
  };
  try {
    // One retry when the draft reads as machine-written (ai/plain-writing.ts).
    const clean = await retryStockPhrasing(await call(), (text) => text, call);
    if (clean.trim()) fields.push({ fieldName: "uncategorized_text", fieldValue: clean });
  } catch (err) {
    console.error(
      "dispute evidence drafting failed; the deterministic fields stand:",
      errorMessage(err),
    );
  }
  return fields;
}
