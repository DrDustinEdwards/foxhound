import { formatMoney } from "@dustinedwards/site-runtime/money";

import type { EvidenceField } from "./stripe-dispute";

export interface PriorCharge {
  date: string;
  amount: number;
  currency: string;
  status: string;
}

export interface DisputeSubscription {
  id: string;
  status: string;
  start_date: string | null;
  canceled_at: string | null;
  plan_amount: number | null;
}

/**
 * Every field is null (or empty) when Stripe could not be read, so intake never waits on it.
 */
export interface DisputeContext {
  customerId: string | null;
  customerName: string | null;
  customerEmail: string | null;
  customerIp: string | null;
  billingAddress: string | null;
  avsResult: string | null;
  cvvResult: string | null;
  radarRiskScore: number | null;
  radarRiskLevel: string | null;
  threeDSecure: string | null;
  serviceDate: Date | null;
  /** Null when the earlier payments could not be read, which is not the same as none. */
  priorChargesCount: number | null;
  priorChargesTotal: number | null;
  priorChargesJson: PriorCharge[];
  /** The subscription the disputed payment was for; null when it was for none. */
  subscriptionJson: DisputeSubscription | null;
  /** What the disputed payment bought, in the merchant's own words at Stripe. */
  purchase: string | null;
  /** The evidence already on the dispute at Stripe; null when the dispute could not be read. */
  stagedEvidence: EvidenceField[] | null;
  smartDisputesStatus: string | null;
}

export function emptyDisputeContext(customerId: string | null = null): DisputeContext {
  return {
    customerId,
    customerName: null,
    customerEmail: null,
    customerIp: null,
    billingAddress: null,
    avsResult: null,
    cvvResult: null,
    radarRiskScore: null,
    radarRiskLevel: null,
    threeDSecure: null,
    serviceDate: null,
    priorChargesCount: null,
    priorChargesTotal: null,
    priorChargesJson: [],
    subscriptionJson: null,
    purchase: null,
    stagedEvidence: null,
    smartDisputesStatus: null,
  };
}

export interface TriageResult {
  recommendation: "fight" | "accept";
  confidence: number;
  reasoning: string;
}

// Below this many minor units of the dispute's own currency, fighting costs more than it recovers.
export const SMALL_DISPUTE_MINOR_UNITS = 5000;

export function calculateTriage(
  context: DisputeContext,
  { amountCents, currency, reason }: { amountCents: number; currency: string; reason: string },
  shipsPhysical: boolean,
): TriageResult {
  // Ahead of every other rule.
  if (amountCents < SMALL_DISPUTE_MINOR_UNITS) {
    return {
      recommendation: "accept",
      confidence: 60,
      reasoning: `Dispute amount under ${formatMoney(SMALL_DISPUTE_MINOR_UNITS, currency)}. Time cost of fighting exceeds expected recovery.`,
    };
  }

  // "line1:<check> zip:<check>" (combineAvs): every check Stripe ran must have passed, none failed.
  const avsChecks = [...(context.avsResult?.matchAll(/:(\S+)/g) ?? [])]
    .map((m) => m[1])
    .filter((check) => check !== "n/a");
  const avsPass = avsChecks.length > 0 && avsChecks.every((check) => check === "pass");
  const cvvPass = context.cvvResult === "pass";

  if (reason === "fraudulent") {
    if (context.priorChargesCount === null) {
      return {
        recommendation: "fight",
        confidence: 55,
        reasoning:
          "Earlier payments by this customer could not be read. Check them in Stripe before you decide.",
      };
    }
    if (context.priorChargesCount >= 3 && avsPass && cvvPass) {
      return {
        recommendation: "fight",
        confidence: 85,
        reasoning: `${context.priorChargesCount} prior successful charges, AVS and CVV both passed.`,
      };
    }
    if (context.priorChargesCount >= 1) {
      return {
        recommendation: "fight",
        confidence: 65,
        reasoning: `${context.priorChargesCount} prior successful charge(s) establish an ongoing relationship.`,
      };
    }
  }

  if (reason === "subscription_canceled") {
    return {
      recommendation: "fight",
      confidence: 80,
      reasoning:
        "Subscription billing disputes are generally winnable with Stripe timeline records.",
    };
  }

  if (reason === "product_not_received") {
    if (shipsPhysical) {
      return {
        recommendation: "accept",
        confidence: 70,
        reasoning:
          "Physical-goods merchant with no tracking evidence attached. Not winnable without proof of delivery.",
      };
    }
    return {
      recommendation: "fight",
      confidence: 75,
      reasoning:
        "Digital or SaaS delivery. Access logs and account activity generally carry this case.",
    };
  }

  return {
    recommendation: "fight",
    confidence: 55,
    reasoning: "Default: marginal case. Submit structured evidence and let the bank decide.",
  };
}

export function contextEvidenceFields(context: DisputeContext): EvidenceField[] {
  const fields: EvidenceField[] = [];
  const add = (fieldName: string, value: string | null) => {
    if (value) fields.push({ fieldName, fieldValue: value });
  };
  add("customer_name", context.customerName);
  add("customer_email_address", context.customerEmail);
  add("customer_purchase_ip", context.customerIp);
  add("billing_address", context.billingAddress);
  const sub = context.subscriptionJson;
  if (sub) {
    const parts = [`Subscription ${sub.id} status ${sub.status}.`];
    if (sub.start_date) parts.push(`Started ${sub.start_date.slice(0, 10)}.`);
    if (sub.canceled_at) parts.push(`Canceled ${sub.canceled_at.slice(0, 10)}.`);
    add("subscription_information", parts.join(" "));
  }
  return fields;
}

export function disputeContextColumns(context: DisputeContext, triage: TriageResult) {
  return {
    customerIp: context.customerIp,
    billingAddress: context.billingAddress,
    avsResult: context.avsResult,
    cvvResult: context.cvvResult,
    radarRiskScore: context.radarRiskScore,
    radarRiskLevel: context.radarRiskLevel,
    threeDSecure: context.threeDSecure,
    priorChargesCount: context.priorChargesCount,
    priorChargesTotal: context.priorChargesTotal,
    priorChargesJson: context.priorChargesJson,
    subscriptionJson: context.subscriptionJson,
    smartDisputesStatus: context.smartDisputesStatus,
    triageRecommendation: triage.recommendation,
    triageConfidence: triage.confidence,
    triageReasoning: triage.reasoning,
  };
}

export type DisputeContextColumns = ReturnType<typeof disputeContextColumns>;

const CARD_CHECK_WORDS: Record<string, string> = {
  pass: "Pass",
  fail: "Fail",
  unavailable: "Unavailable",
  unchecked: "Not checked",
  "n/a": "Not checked",
};

/** A bare check ("pass", the CVV) or the stored AVS pair ("line1:pass zip:fail"), in words. */
export function humanCardCheck(raw: string | null): string {
  if (!raw) return "Unavailable";
  const pair = /^line1:(\S+) zip:(\S+)$/.exec(raw);
  if (pair) {
    return `Address ${CARD_CHECK_WORDS[pair[1]] ?? pair[1]}, ZIP ${CARD_CHECK_WORDS[pair[2]] ?? pair[2]}`;
  }
  return CARD_CHECK_WORDS[raw] ?? raw;
}

export function humanSmartDisputes(raw: string | null): string {
  if (!raw) return "Unknown";
  const map: Record<string, string> = {
    available: "Eligible",
    not_eligible: "Not eligible",
    requires_evidence: "Requires more data",
  };
  return map[raw] ?? raw;
}

function humanRadarLevel(raw: string | null): string {
  if (!raw) return "";
  const map: Record<string, string> = {
    normal: "Normal",
    elevated: "Elevated",
    highest: "Highest",
  };
  return map[raw] ?? raw;
}

export function radarWords(score: number | null, level: string | null): string | null {
  if (score === null && !level) return null;
  return `${score ?? "?"}/100${level ? ` - ${humanRadarLevel(level)}` : ""}`;
}

/**
 * JSON columns, read defensively.
 */
export function readPriorCharges(raw: unknown): PriorCharge[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (c): c is PriorCharge =>
      !!c &&
      typeof c === "object" &&
      typeof (c as PriorCharge).date === "string" &&
      typeof (c as PriorCharge).amount === "number",
  );
}

export function readSubscription(raw: unknown): DisputeSubscription | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as DisputeSubscription;
  return typeof s.id === "string" && typeof s.status === "string" ? s : null;
}
