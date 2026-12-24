import { eq } from "drizzle-orm";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { accounts, customerContext, healthScoreHistory, mrrSnapshots, predictions } from "~/db";
import { percent } from "capsomer/behavior/meter";
import { churnRateAlt } from "~/lib/intelligence/churn";
import { WATCH_CEILING } from "~/lib/intelligence/health-band";
import {
  getChurnView,
  getHealthDistribution,
  type ChurnView,
} from "~/lib/intelligence/trends.server";
import { getIntelligenceOverview } from "~/lib/intelligence/views.server";
import IntelligenceChurn from "~/routes/app/intelligence/churn";

import { createInMemoryDb } from "./helpers/inmemory-db";

const ACCOUNT_ID = "acct_churn";
const NOW = Date.parse("2026-07-25T00:00:00.000Z");

async function setup(
  opts: {
    scored?: { score: number | null; mrrCents: number; name?: string }[];
    snapshots?: { monthsAgo: number; vol: number | null; invol: number | null }[];
  } = {},
) {
  const { db } = createInMemoryDb();
  const now = new Date(NOW);
  await db.insert(accounts).values({ id: ACCOUNT_ID, name: "Churn Co", createdAt: now });

  const rows = opts.scored ?? [];
  if (rows.length > 0) {
    await db.insert(customerContext).values(
      rows.map((r, i) => ({
        id: `cc_${i}`,
        accountId: ACCOUNT_ID,
        stripeCustomerId: `cus_${i}`,
        customerName: r.name ?? `Customer ${i}`,
        healthScore: r.score,
        mrrContributionCents: r.mrrCents,
        createdAt: now,
        updatedAt: now,
      })),
    );
  }

  for (const [i, s] of (opts.snapshots ?? []).entries()) {
    const at = new Date(NOW);
    at.setUTCMonth(at.getUTCMonth() - s.monthsAgo);
    await db.insert(mrrSnapshots).values({
      id: `snap_${i}`,
      accountId: ACCOUNT_ID,
      snapshotDate: at,
      totalMrrCents: 100_000,
      newMrrCents: 0,
      expansionMrrCents: 0,
      contractionMrrCents: 0,
      churnMrrCents: 0,
      reactivationMrrCents: 0,
      activeCustomersCount: 1,
      newCustomersCount: 0,
      churnedCustomersCount: 0,
      perPlanBreakdown: {},
      perCohortBreakdown: {},
      perChannelBreakdown: {},
      voluntaryChurnRateBps: s.vol,
      involuntaryChurnRateBps: s.invol,
      currency: "usd",
      createdAt: now,
    });
  }
  return db;
}

describe("getChurnView bands", () => {
  it("excludes unscored customers from the share denominator", async () => {
    const db = await setup({
      scored: [
        { score: 20, mrrCents: 5000 },
        { score: 90, mrrCents: 5000 },
        { score: null, mrrCents: 90_000 }, // unscored, huge MRR
      ],
    });
    const view = await getChurnView(db, ACCOUNT_ID, NOW);
    expect(view.scoredMrrCents).toBe(10_000);
    expect(view.scoredCustomerCount).toBe(2);
    const shares = view.bands.map((b) => percent(b.mrrCents, view.scoredMrrCents));
    expect(shares.reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("counts only customers who pay today, so the bands add up to the active customers", async () => {
    const db = await setup({
      scored: [
        { score: 20, mrrCents: 5000 },
        { score: 10, mrrCents: 0 }, // canceled: scored, no MRR left to lose
        { score: 90, mrrCents: 5000 },
        { score: 95, mrrCents: 0 },
      ],
    });
    const view = await getChurnView(db, ACCOUNT_ID, NOW);
    expect(view.scoredCustomerCount).toBe(2);
    expect(view.bands.map((b) => b.customerCount)).toEqual([1, 0, 1]);
    expect(view.topHighRisk.map((r) => r.healthScore)).toEqual([20]);
  });

  it("the overview counts the same paying customers in its bands and at-risk list", async () => {
    const db = await setup({
      scored: [
        { score: 20, mrrCents: 5000 },
        { score: 10, mrrCents: 0 },
        { score: 90, mrrCents: 5000 },
      ],
    });
    const overview = await getIntelligenceOverview(db, ACCOUNT_ID);
    expect(overview.scoreDistribution).toEqual({ healthy: 1, watch: 0, atRisk: 1 });
    expect(overview.mrrAtRiskCents).toBe(5000);
    expect(overview.topAtRisk.map((c) => c.healthScore)).toEqual([20]);
  });

  it("reports zero across the board for an account with no scored customers", async () => {
    const db = await setup({ scored: [{ score: null, mrrCents: 1000 }] });
    const view = await getChurnView(db, ACCOUNT_ID, NOW);
    expect(view.scoredCustomerCount).toBe(0);
    expect(view.topHighRisk).toEqual([]);
  });
});

describe("getChurnView currency", () => {
  it("is the account's currency, falling back to usd", async () => {
    const db = await setup({ scored: [{ score: 20, mrrCents: 5000 }] });
    expect((await getChurnView(db, ACCOUNT_ID, NOW)).currency).toBe("usd");
    await db.update(accounts).set({ currency: "eur" }).where(eq(accounts.id, ACCOUNT_ID));
    expect((await getChurnView(db, ACCOUNT_ID, NOW)).currency).toBe("eur");
  });
});

describe("getChurnView prediction outcomes", () => {
  it("counts graded predictions by the band of their score, and leaves pending ones out", async () => {
    const db = await setup({ scored: [{ score: 20, mrrCents: 5000 }] });
    const graded = new Date(NOW);
    const rows: { score: number; outcome: "churned" | "retained" | null }[] = [
      { score: 10, outcome: "churned" },
      { score: 30, outcome: "retained" },
      { score: WATCH_CEILING - 1, outcome: "churned" },
      { score: WATCH_CEILING, outcome: "retained" },
      { score: 15, outcome: null },
    ];
    await db.insert(predictions).values(
      rows.map((r, i) => ({
        id: `pred_${i}`,
        accountId: ACCOUNT_ID,
        stripeCustomerId: `cus_${i}`,
        score: r.score,
        horizonDays: 30,
        predictedAt: graded,
        realizedOutcome: r.outcome,
        gradedAt: r.outcome ? graded : null,
      })),
    );
    const view = await getChurnView(db, ACCOUNT_ID, NOW);
    const byBand = Object.fromEntries(view.outcomes.map((o) => [o.band, o]));
    expect(byBand).toEqual({
      at_risk: { band: "at_risk", graded: 2, churned: 1 },
      watch: { band: "watch", graded: 1, churned: 1 },
      healthy: { band: "healthy", graded: 1, churned: 0 },
    });
  });
});

describe("getChurnView rate series", () => {
  it("preserves a null rate rather than coercing it to zero", async () => {
    const db = await setup({ snapshots: [{ monthsAgo: 1, vol: null, invol: null }] });
    const view = await getChurnView(db, ACCOUNT_ID, NOW);
    expect(view.ratePoints[0].voluntaryPct).toBeNull();
    expect(view.ratePoints[0].involuntaryPct).toBeNull();
  });

  it("converts basis points to percent, orders oldest first and excludes snapshots outside the window", async () => {
    const db = await setup({
      snapshots: [
        { monthsAgo: 4, vol: 900, invol: 900 }, // outside the 90-day window
        { monthsAgo: 2, vol: 150, invol: 320 },
        { monthsAgo: 1, vol: 100, invol: 250 },
      ],
    });
    const view = await getChurnView(db, ACCOUNT_ID, NOW);
    expect(view.ratePoints).toHaveLength(2);
    expect(view.ratePoints[0].at.getTime()).toBeLessThan(view.ratePoints[1].at.getTime());
    expect(view.ratePoints.map((p) => p.voluntaryPct)).toEqual([1.5, 1]);
    expect(view.ratePoints.map((p) => p.involuntaryPct)).toEqual([3.2, 2.5]);
  });
});

describe("churnRateAlt", () => {
  const at = (d: string) => new Date(`${d}T00:00:00Z`);

  it("names the month of each series' first and last value, skipping gaps", () => {
    expect(
      churnRateAlt([
        { at: at("2025-09-01"), involuntaryPct: 2, voluntaryPct: null },
        { at: at("2025-10-01"), involuntaryPct: 2.5, voluntaryPct: 1 },
        { at: at("2025-11-01"), involuntaryPct: 3.25, voluntaryPct: 1.5 },
        { at: at("2025-12-01"), involuntaryPct: null, voluntaryPct: 1.25 },
      ]),
    ).toBe(
      "Monthly churn rate, Sep 2025 to Dec 2025. Involuntary churn went from 2% in Sep 2025 to 3.25% in Nov 2025; voluntary churn went from 1% in Oct 2025 to 1.25% in Dec 2025.",
    );
  });
});

describe("the churn page", () => {
  const Page = IntelligenceChurn as unknown as (props: {
    loaderData: { entitled?: true; view: ChurnView };
  }) => ReactElement;
  const render = (view: Partial<ChurnView>) =>
    renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(Page, {
          loaderData: {
            entitled: true,
            view: {
              currency: "usd",
              bands: [{ band: "at_risk", customerCount: 1, mrrCents: 5000 }],
              scoredMrrCents: 5000,
              scoredCustomerCount: 1,
              topHighRisk: [],
              ratePoints: [],
              outcomes: [],
              ...view,
            },
          },
        }),
      ),
    );

  it("leaves the rate chart out when no snapshot has a rate", () => {
    const html = render({
      bands: [],
      scoredMrrCents: 0,
      scoredCustomerCount: 0,
      ratePoints: [{ at: new Date("2026-01-01T00:00:00Z"), voluntaryPct: 0, involuntaryPct: null }],
    });
    expect(html).not.toContain("Churn rate over time");
    expect(html).not.toContain("data-enarratio");
  });

  it("shows the account's own currency, not a dollar sign", () => {
    const html = render({ currency: "eur" });
    expect(html).toContain("€50");
    expect(html).not.toContain("$50");
  });

  it("shows each band's churn rate once its predictions are graded", () => {
    const html = render({ outcomes: [{ band: "at_risk", graded: 4, churned: 1 }] });
    expect(html).toContain("25% churned within 30 days · 4 graded predictions");
    expect(html.match(/churned within/g)).toHaveLength(1);
  });
});

describe("getHealthDistribution", () => {
  const NOW = Date.UTC(2026, 7, 29, 12, 0, 0);

  async function seed(scores: { score: number; daysAgo: number }[]) {
    const { db } = createInMemoryDb();
    const now = new Date(NOW);
    await db
      .insert(accounts)
      .values({ id: "acc_1", name: "Acme", currency: "usd", createdAt: now });
    await db.insert(customerContext).values({
      id: "cc_1",
      accountId: "acc_1",
      stripeCustomerId: "cus_1",
      createdAt: now,
      updatedAt: now,
    });
    let n = 0;
    for (const s of scores) {
      await db.insert(healthScoreHistory).values({
        id: "hsh_" + n++,
        accountId: "acc_1",
        customerContextId: "cc_1",
        stripeCustomerId: "cus_1",
        recordedAt: new Date(NOW - s.daysAgo * 86_400_000),
        healthScore: s.score,
        healthFactors: [],
        scoreSource: "test",
      });
    }
    return db;
  }

  it("buckets per UTC day and counts by band", async () => {
    const db = await seed([
      { score: 35, daysAgo: 1 },
      { score: 50, daysAgo: 1 },
      { score: WATCH_CEILING, daysAgo: 1 },
    ]);
    const days = await getHealthDistribution(db, "acc_1", NOW);
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ atRisk: 1, watch: 1, healthy: 1 });
  });

  it("excludes history older than the 90 day window", async () => {
    const db = await seed([
      { score: 10, daysAgo: 5 },
      { score: 10, daysAgo: 120 },
    ]);
    const days = await getHealthDistribution(db, "acc_1", NOW);
    expect(days).toHaveLength(1);
    expect(days[0].atRisk).toBe(1);
  });

  it("samples every 7th day and always keeps the last", async () => {
    const db = await seed(Array.from({ length: 15 }, (_, i) => ({ score: 90, daysAgo: 14 - i })));
    const days = await getHealthDistribution(db, "acc_1", NOW);
    expect(days.map((d) => d.date)).toEqual(["2026-08-15", "2026-08-22", "2026-08-29"]);
  });
});
