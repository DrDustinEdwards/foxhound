import type { customerContext, intelligenceReports, mrrSnapshots } from "~/db";
import { narrativeFactsFor, writeIntelligenceNarrative } from "~/lib/intelligence/narrative";
import type { HealthFactor } from "~/lib/intelligence/risk";

// Written by the same template real merchants get (narrative.ts). The demo account is firewalled out of the nightly
// run, so this is the only narrative it gets.

type IntelligenceReportInsert = typeof intelligenceReports.$inferInsert;
type CustomerContextInsert = typeof customerContext.$inferInsert;
type MrrSnapshotInsert = typeof mrrSnapshots.$inferInsert;

export interface NarrativeSeed {
  report: IntelligenceReportInsert;
  /** By customer_context id, for each at-risk customer the narrative names. */
  assessments: Map<string, string>;
}

export function buildNarrativeSeed(input: {
  accountId: string;
  now: Date;
  customers: readonly CustomerContextInsert[];
  latestMrr: MrrSnapshotInsert | undefined;
  idPrefix: string;
}): NarrativeSeed {
  const { accountId, now, customers, latestMrr, idPrefix } = input;
  const scored = customers
    .filter((c) => c.healthScore != null)
    .map((c) => ({
      customerContextId: c.id!,
      stripeCustomerId: c.stripeCustomerId,
      customerName: c.customerName ?? null,
      mrrContributionCents: c.mrrContributionCents ?? 0,
      score: c.healthScore!,
      factors: (c.healthFactors as HealthFactor[] | null | undefined) ?? [],
    }));
  const result = writeIntelligenceNarrative(
    narrativeFactsFor({
      currency: "usd",
      mrrLatest: latestMrr
        ? {
            totalMrrCents: latestMrr.totalMrrCents ?? 0,
            newMrrCents: latestMrr.newMrrCents ?? 0,
            expansionMrrCents: latestMrr.expansionMrrCents ?? 0,
            contractionMrrCents: latestMrr.contractionMrrCents ?? 0,
            churnMrrCents: latestMrr.churnMrrCents ?? 0,
            reactivationMrrCents: latestMrr.reactivationMrrCents ?? 0,
          }
        : null,
      scored,
    }),
  );
  const idByCustomer = new Map(scored.map((c) => [c.stripeCustomerId, c.customerContextId]));
  const assessments = new Map<string, string>();
  for (const a of result.customerAssessments) {
    const id = idByCustomer.get(a.stripeCustomerId);
    if (id) assessments.set(id, a.assessment);
  }
  return {
    report: {
      id: `${idPrefix}report_0`,
      accountId,
      reportMonth: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
      narrative: result.narrative,
      generatedAt: now,
    },
    assessments,
  };
}
