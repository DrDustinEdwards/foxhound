import { describe, expect, it } from "vitest";

import {
  NOT_ENOUGH_DATA_NARRATIVE,
  narrativeFactsFor,
  writeIntelligenceNarrative,
  type NarrativeFacts,
} from "~/lib/intelligence/narrative";

const EMPTY_FACTS: NarrativeFacts = {
  currency: "usd",
  mrrIncomplete: false,
  otherCurrencySubscriptions: 0,
  totalMrrCents: 0,
  newMrrCents: 0,
  expansionMrrCents: 0,
  contractionMrrCents: 0,
  churnMrrCents: 0,
  reactivationMrrCents: 0,
  mrrAtRiskCents: 0,
  atRiskCustomerCount: 0,
  topAtRiskCustomers: [],
};

describe("writeIntelligenceNarrative", () => {
  it("says there is not enough data, with no assessments, when there are no facts", () => {
    expect(writeIntelligenceNarrative(EMPTY_FACTS)).toEqual({
      narrative: NOT_ENOUGH_DATA_NARRATIVE,
      customerAssessments: [],
    });
  });

  it("says when nothing moved and nobody is at risk, rather than listing zeros", () => {
    expect(writeIntelligenceNarrative({ ...EMPTY_FACTS, totalMrrCents: 100_000 }).narrative).toBe(
      "Total MRR is $1,000.00. No MRR has moved this month. No customer is at risk right now.",
    );
  });

  it("names a net loss and joins factor details into one sentence", () => {
    const result = writeIntelligenceNarrative({
      ...EMPTY_FACTS,
      totalMrrCents: 100_000,
      churnMrrCents: 5_000,
      mrrAtRiskCents: 2_000,
      atRiskCustomerCount: 1,
      topAtRiskCustomers: [
        {
          stripeCustomerId: "cus_1",
          customerName: null,
          healthScore: 18,
          mrrContributionCents: 2_000,
          currency: "usd",
          factorDetails: ["Health trended from 78 to 18 (failed payment).", "subscribed 40 days"],
        },
      ],
    });
    expect(result.narrative).toBe(
      "Total MRR is $1,000.00. This month so far: $50.00 churned, a net loss of $50.00. " +
        "$20.00 of MRR is at risk across 1 customer. The lowest health score is cus_1 at 18/100.",
    );
    expect(result.customerAssessments).toEqual([
      {
        stripeCustomerId: "cus_1",
        assessment:
          "Health score 18/100 on $20.00 of MRR. Health trended from 78 to 18 (failed payment); subscribed 40 days.",
      },
    ]);
  });
});

describe("narrativeFactsFor", () => {
  it("leaves a canceled customer out of the at-risk facts: no MRR is left to lose", () => {
    const customer = (id: string, score: number, mrrContributionCents: number) => ({
      customerContextId: `cc_${id}`,
      stripeCustomerId: `cus_${id}`,
      customerName: id,
      score,
      mrrContributionCents,
      currency: "usd",
      factors: [],
    });
    const facts = narrativeFactsFor({
      currency: "usd",
      mrrIncomplete: false,
      otherCurrencySubscriptions: 0,
      mrrLatest: null,
      scored: [customer("paying", 20, 5000), customer("canceled", 10, 0)],
    });
    expect(facts.atRiskCustomerCount).toBe(1);
    expect(facts.mrrAtRiskCents).toBe(5000);
    expect(facts.topAtRiskCustomers.map((c) => c.stripeCustomerId)).toEqual(["cus_paying"]);
  });
});
