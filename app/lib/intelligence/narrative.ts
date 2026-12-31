import { capitalize, plural } from "@drdustinedwards/site-helpers/text";
import { HEALTH_SCORE_AT_RISK_THRESHOLD, INTELLIGENCE_NARRATIVE_TOP_N } from "~/lib/constants";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import { MRR_INCOMPLETE_SENTENCE, otherCurrencySentence } from "./dashboard";

// Written from a template, no model call: Intelligence is free (AI stays on the paths that earn a fee), and the
// text cannot say anything the computed facts do not.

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
  /** The last nightly run did not reach every customer, so its MRR is unknown (trends.server.ts isMrrIncomplete). */
  mrrIncomplete: boolean;
  /** Left out of every figure here (trends.server.ts countOtherCurrencySubscriptions). */
  otherCurrencySubscriptions: number;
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

function hasNarrativeFacts(facts: NarrativeFacts): boolean {
  return facts.mrrIncomplete || facts.totalMrrCents > 0 || facts.topAtRiskCustomers.length > 0;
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

/** The movements are the month's so far (stats.server.ts getMrrAnalytics). */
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
  if (moved.length === 0) return "No MRR has moved this month.";
  const net =
    facts.newMrrCents +
    facts.expansionMrrCents +
    facts.reactivationMrrCents -
    facts.contractionMrrCents -
    facts.churnMrrCents;
  const netText =
    net === 0 ? "no net change" : `a net ${net > 0 ? "gain" : "loss"} of ${money(Math.abs(net))}`;
  return `This month so far: ${moved.join(", ")}, ${netText}.`;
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

/** From tonight's run, or the stored scores for a report asked for during the day (report-generate.server.ts). */
export interface NarrativeCustomer {
  customerContextId: string;
  stripeCustomerId: string;
  customerName: string | null;
  mrrContributionCents: number;
  /** What mrrContributionCents is in. */
  currency: string;
  score: number;
  factors: readonly { detail: string }[];
}

/** One computation for the nightly run and the dashboard's button. */
export function narrativeFactsFor(input: {
  currency: string;
  mrrIncomplete: boolean;
  otherCurrencySubscriptions: number;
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
  // At risk means paying today: a canceled customer keeps a low score with no MRR to lose (as in trends.server.ts).
  const atRisk = scored
    .filter(
      (c) =>
        c.score < HEALTH_SCORE_AT_RISK_THRESHOLD &&
        c.mrrContributionCents > 0 &&
        c.currency === currency,
    )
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
    mrrIncomplete: input.mrrIncomplete,
    otherCurrencySubscriptions: input.otherCurrencySubscriptions,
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

export function writeIntelligenceNarrative(facts: NarrativeFacts): NarrativeResult {
  if (!hasNarrativeFacts(facts)) {
    return { narrative: NOT_ENOUGH_DATA_NARRATIVE, customerAssessments: [] };
  }
  const mrr = facts.mrrIncomplete
    ? [MRR_INCOMPLETE_SENTENCE]
    : [
        `Total MRR is ${formatMoney(facts.totalMrrCents, facts.currency)}.`,
        movementSentence(facts),
      ];
  const leftOut = otherCurrencySentence(facts.otherCurrencySubscriptions, facts.currency);
  const narrative = [...mrr, ...(leftOut ? [leftOut] : []), riskSentence(facts)].join(" ");
  return {
    narrative,
    customerAssessments: facts.topAtRiskCustomers.map((c) => ({
      stripeCustomerId: c.stripeCustomerId,
      assessment: assessmentFor(c),
    })),
  };
}

/** Longest first so a name inside a longer one is not half-replaced; one-character names are skipped. */
export function replaceableNames(names: readonly string[]): string[] {
  return [...new Set(names.map((name) => name.trim()))]
    .filter((name) => name.length > 1)
    .sort((a, b) => b.length - a.length);
}

/** For agents, which carry no customer name: the field redactor cannot see into text, and an older stored report
 *  may name anyone, so every name the account holds is replaced. */
export function narrativeWithCustomerIds(
  narrative: string,
  customers: readonly { stripeCustomerId: string; customerName: string | null }[],
): string {
  const idOf = new Map(customers.map((c) => [c.customerName?.trim() ?? "", c.stripeCustomerId]));
  let text = narrative;
  for (const name of replaceableNames([...idOf.keys()]))
    text = text.split(name).join(idOf.get(name)!);
  // A stored report can name a customer since renamed or erased. The template names one, in this sentence.
  return text.replace(
    /(The lowest health score is )(?!cus_).+?( at \d+\/100\.)/g,
    "$1one customer's$2",
  );
}
