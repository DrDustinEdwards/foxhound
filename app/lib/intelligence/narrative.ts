import { capitalize, plural } from "@drdustinedwards/site-helpers/text";
import { HEALTH_SCORE_AT_RISK_THRESHOLD, INTELLIGENCE_NARRATIVE_TOP_N } from "~/lib/constants";
import { formatMoney } from "@dustinedwards/site-runtime/money";

// The Intelligence narrative and per-customer assessments, written from a template: Intelligence is free, so it
// makes no model call (AI stays on the paths that earn a fee: recovery emails and dispute evidence). Every
// number and customer is a real value narrativeFactsFor takes from what the engine computed, so the text cannot
// say anything the facts do not.

interface AtRiskCustomerFact {
  stripeCustomerId: string;
  customerName: string | null;
  healthScore: number;
  mrrContributionCents: number;
  currency: string;
  factorDetails: string[];
}

export interface NarrativeFacts {
  currency: string;
  totalMrrCents: number;
  newMrrCents: number;
  expansionMrrCents: number;
  contractionMrrCents: number;
  churnMrrCents: number;
  reactivationMrrCents: number;
  mrrAtRiskCents: number;
  atRiskCustomerCount: number;
  topAtRiskCustomers: AtRiskCustomerFact[];
}

/** True when there is anything real to narrate; a brand-new account has nothing to say, an honest empty state. */
function hasNarrativeFacts(facts: NarrativeFacts): boolean {
  return facts.totalMrrCents > 0 || facts.topAtRiskCustomers.length > 0;
}

export const NOT_ENOUGH_DATA_NARRATIVE =
  "Not enough data yet for a narrative. Once a full billing cycle has synced, this report will summarize MRR movement and the customers most at risk.";

interface NarrativeCustomerAssessment {
  stripeCustomerId: string;
  assessment: string;
}

export interface NarrativeResult {
  narrative: string;
  customerAssessments: NarrativeCustomerAssessment[];
}

function factorSentence(details: string[]): string {
  const text = details.map((d) => d.replace(/\.$/, "")).join("; ");
  return `${capitalize(text)}.`;
}

/** The latest snapshot's movements; snapshots are daily, so they are the change since the day before. */
function movementSentence(facts: NarrativeFacts): string {
  const money = (cents: number) => formatMoney(cents, facts.currency);
  const parts = [
    [facts.newMrrCents, "new"],
    [facts.expansionMrrCents, "expansion"],
    [facts.reactivationMrrCents, "reactivation"],
    [facts.contractionMrrCents, "contraction"],
    [facts.churnMrrCents, "churned"],
  ] as const;
  const moved = parts
    .filter(([cents]) => cents !== 0)
    .map(([cents, label]) => `${money(cents)} ${label}`);
  if (moved.length === 0) return "No MRR moved since the day before.";
  const net =
    facts.newMrrCents +
    facts.expansionMrrCents +
    facts.reactivationMrrCents -
    facts.contractionMrrCents -
    facts.churnMrrCents;
  const netText =
    net === 0 ? "no net change" : `a net ${net > 0 ? "gain" : "loss"} of ${money(Math.abs(net))}`;
  return `Since the day before: ${moved.join(", ")}, ${netText}.`;
}

function riskSentence(facts: NarrativeFacts): string {
  if (facts.atRiskCustomerCount === 0) return "No customer is at risk right now.";
  const who = plural(facts.atRiskCustomerCount, "customer");
  const lowest = facts.topAtRiskCustomers[0];
  const lowestText = lowest
    ? ` The lowest health score is ${lowest.customerName ?? lowest.stripeCustomerId} at ${lowest.healthScore}/100.`
    : "";
  return `${formatMoney(facts.mrrAtRiskCents, facts.currency)} of MRR is at risk across ${who}.${lowestText}`;
}

function assessmentFor(c: AtRiskCustomerFact): string {
  const head = `Health score ${c.healthScore}/100 on ${formatMoney(c.mrrContributionCents, c.currency)} of MRR.`;
  return c.factorDetails.length > 0 ? `${head} ${factorSentence(c.factorDetails)}` : head;
}

/** A scored customer as the narrative needs it: from tonight's run, or from the scores customer_context holds
 *  when a merchant asks for a report during the day (report-generate.server.ts). */
export interface NarrativeCustomer {
  customerContextId: string;
  stripeCustomerId: string;
  customerName: string | null;
  mrrContributionCents: number;
  score: number;
  factors: readonly { detail: string }[];
}

/** The narrative's facts: the latest MRR snapshot's movements and the at-risk customers, lowest score first,
 *  capped at INTELLIGENCE_NARRATIVE_TOP_N. One computation for the nightly run and the dashboard's button. */
export function narrativeFactsFor(input: {
  currency: string;
  mrrLatest: {
    totalMrrCents: number;
    newMrrCents: number;
    expansionMrrCents: number;
    contractionMrrCents: number;
    churnMrrCents: number;
    reactivationMrrCents: number;
  } | null;
  scored: readonly NarrativeCustomer[];
}): NarrativeFacts {
  const { currency, mrrLatest, scored } = input;
  // At risk means paying today: a canceled customer keeps a low score and has no MRR left to lose, and the
  // churn view's bands leave it out the same way (trends.server.ts).
  const atRisk = scored
    .filter((c) => c.score < HEALTH_SCORE_AT_RISK_THRESHOLD && c.mrrContributionCents > 0)
    .sort((a, b) => a.score - b.score);
  const topAtRiskCustomers: AtRiskCustomerFact[] = atRisk
    .slice(0, INTELLIGENCE_NARRATIVE_TOP_N)
    .map((c) => ({
      stripeCustomerId: c.stripeCustomerId,
      customerName: c.customerName,
      healthScore: c.score,
      mrrContributionCents: c.mrrContributionCents,
      currency,
      factorDetails: c.factors.map((f) => f.detail),
    }));
  return {
    currency,
    totalMrrCents: mrrLatest?.totalMrrCents ?? 0,
    newMrrCents: mrrLatest?.newMrrCents ?? 0,
    expansionMrrCents: mrrLatest?.expansionMrrCents ?? 0,
    contractionMrrCents: mrrLatest?.contractionMrrCents ?? 0,
    churnMrrCents: mrrLatest?.churnMrrCents ?? 0,
    reactivationMrrCents: mrrLatest?.reactivationMrrCents ?? 0,
    mrrAtRiskCents: atRisk.reduce((sum, c) => sum + c.mrrContributionCents, 0),
    atRiskCustomerCount: atRisk.length,
    topAtRiskCustomers,
  };
}

/** The narrative and per-customer assessments, nightly or on the dashboard's button. Pure: with no facts it
 *  returns the not-enough-data message and no assessments. */
export function writeIntelligenceNarrative(facts: NarrativeFacts): NarrativeResult {
  if (!hasNarrativeFacts(facts)) {
    return { narrative: NOT_ENOUGH_DATA_NARRATIVE, customerAssessments: [] };
  }
  const narrative = [
    `Total MRR is ${formatMoney(facts.totalMrrCents, facts.currency)}.`,
    movementSentence(facts),
    riskSentence(facts),
  ].join(" ");
  return {
    narrative,
    customerAssessments: facts.topAtRiskCustomers.map((c) => ({
      stripeCustomerId: c.stripeCustomerId,
      assessment: assessmentFor(c),
    })),
  };
}

/** The names to replace in a narrative, longest first so a name inside a longer one is not half-replaced. A
 *  one-character name is skipped: it identifies nobody and would mangle the sentence. */
export function replaceableNames(names: readonly string[]): string[] {
  return [...new Set(names.map((name) => name.trim()))]
    .filter((name) => name.length > 1)
    .sort((a, b) => b.length - a.length);
}

/** A stored narrative with every customer's name replaced by their Stripe customer id, for an agent
 *  (agent tools carry no customer name). The field redactor cannot see into text, and an older stored report may
 *  name customers anywhere, so every name the account holds is replaced. */
export function narrativeWithCustomerIds(
  narrative: string,
  customers: readonly { stripeCustomerId: string; customerName: string | null }[],
): string {
  const idOf = new Map(customers.map((c) => [c.customerName?.trim() ?? "", c.stripeCustomerId]));
  let text = narrative;
  for (const name of replaceableNames([...idOf.keys()]))
    text = text.split(name).join(idOf.get(name)!);
  return text;
}
