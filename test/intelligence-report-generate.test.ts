import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { aiCalls, customerContext, intelligenceReports, mrrSnapshots } from "~/db";
import { INTELLIGENCE_REPORT_HOURLY_LIMIT } from "~/lib/constants";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addCustomer } from "./helpers/seed";
import { makeRateLimiterNamespace } from "./helpers/rate-limiter";

// Intelligence is free, so the report is a template and the button never calls a
// model: ~/lib/ai/client throws here if it is reached.

const createMock = vi.fn();
vi.mock("~/lib/ai/client", () => {
  const refuse = () => {
    createMock();
    throw new Error("Intelligence must not call a model");
  };
  return { askModel: refuse, askStructured: refuse };
});

const { generateMonthlyReport } = await import("~/lib/intelligence/report-generate.server");

const NOW = Date.UTC(2026, 9, 15, 12, 0, 0);

// The hourly limit lives on the RATE_LIMITER Durable Object, which serializes
// every check for one key, so parallel clicks cannot all slip past a count.
// The fake namespace runs site-runtime's counting on SQLite, with a clock the
// test moves.
let clock = NOW;
const fakeRateLimiter = () => makeRateLimiterNamespace(() => clock);
let limiter = fakeRateLimiter();
let ENV = { RATE_LIMITER: limiter } as unknown as Env;

async function seed() {
  const { sqlite, db } = createInMemoryDb();
  const now = new Date(NOW);
  addAccount(sqlite, { id: "acc_1", currency: "usd" });
  await db.insert(mrrSnapshots).values({
    id: "mrr_1",
    accountId: "acc_1",
    snapshotDate: new Date(Date.UTC(2026, 9, 1, 4)),
    totalMrrCents: 500_000,
    newMrrCents: 20_000,
    expansionMrrCents: 5_000,
    contractionMrrCents: 1_000,
    churnMrrCents: 3_000,
    reactivationMrrCents: 0,
    activeCustomersCount: 40,
    newCustomersCount: 2,
    churnedCustomersCount: 1,
    perPlanBreakdown: {},
    perCohortBreakdown: [],
    perChannelBreakdown: {},
    currency: "usd",
    createdAt: now,
  });
  addCustomer(sqlite, {
    id: "cc_1",
    accountId: "acc_1",
    stripeCustomerId: "cus_low",
    customerName: "Low Co",
    mrrContributionCents: 9_900,
    healthScore: 20,
    healthFactors: [{ key: "refunds", points: -10, detail: "2 refunds on record" }],
  } as never);
  return { sqlite, db };
}

beforeEach(() => {
  createMock.mockReset();
  clock = NOW;
  limiter = fakeRateLimiter();
  ENV = { RATE_LIMITER: limiter } as unknown as Env;
});

describe("generateMonthlyReport", () => {
  it("refuses a month that is not YYYY-MM, and any month but the current one", async () => {
    const { db } = await seed();
    for (const [month, error] of [
      ["2026-13", "invalid_month"],
      ["oct", "invalid_month"],
      ["2026-09", "not_current_month"],
    ]) {
      expect(await generateMonthlyReport(ENV, db, "acc_1", month!, NOW)).toEqual({
        ok: false,
        error,
      });
    }
  });

  it("writes this month's report from the engine's facts, with no model call", async () => {
    const { db } = await seed();
    const result = await generateMonthlyReport(ENV, db, "acc_1", "2026-10", NOW);
    const narrative =
      "Total MRR is $5,000.00. This month so far: $200.00 new, $50.00 expansion, $10.00 contraction, " +
      "$30.00 churned, a net gain of $210.00. $99.00 of MRR is at risk across 1 customer. " +
      "The lowest health score is Low Co at 20/100.";
    expect(result).toEqual({ ok: true, month: "2026-10", narrative });

    const reports = await db
      .select()
      .from(intelligenceReports)
      .where(eq(intelligenceReports.accountId, "acc_1"));
    expect(reports).toHaveLength(1);
    expect(reports[0]!.reportMonth.toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(reports[0]!.narrative).toBe(narrative);
    const [cc] = await db.select().from(customerContext).where(eq(customerContext.id, "cc_1"));
    expect(cc!.aiAssessment).toBe("Health score 20/100 on $99.00 of MRR. 2 refunds on record.");
    expect(await db.select().from(aiCalls)).toHaveLength(0);
    expect(createMock).not.toHaveBeenCalled();
  });

  it("says MRR is incomplete, with no total, when the last nightly run stopped before every customer", async () => {
    const { db } = await seed();
    await db.update(customerContext).set({ lastSeenAt: new Date(NOW) });
    const result = await generateMonthlyReport(ENV, db, "acc_1", "2026-10", NOW);
    expect(result).toEqual({
      ok: true,
      month: "2026-10",
      narrative:
        "The last nightly update could not read every Stripe customer on this account, so total MRR is not up to " +
        "date. Health scores cover only the customers it read. $99.00 of MRR is at risk across 1 customer. " +
        "The lowest health score is Low Co at 20/100.",
    });
  });

  it("allows the hourly limit of generations per account and refuses the next", async () => {
    const { db } = await seed();
    for (let i = 0; i < INTELLIGENCE_REPORT_HOURLY_LIMIT; i++) {
      expect(await generateMonthlyReport(ENV, db, "acc_1", "2026-10", NOW)).toMatchObject({
        ok: true,
      });
    }
    expect(await generateMonthlyReport(ENV, db, "acc_1", "2026-10", NOW)).toEqual({
      ok: false,
      error: "rate_limited",
    });
    expect(limiter.names.every((k) => k === "intelligence-report:acc_1")).toBe(true);
  });

  it("starts a fresh hour once the hour has passed", async () => {
    const { db } = await seed();
    for (let i = 0; i <= INTELLIGENCE_REPORT_HOURLY_LIMIT; i++)
      await generateMonthlyReport(ENV, db, "acc_1", "2026-10", NOW);
    clock = NOW + 60 * 60 * 1000;
    expect(await generateMonthlyReport(ENV, db, "acc_1", "2026-10", NOW)).toMatchObject({
      ok: true,
    });
  });

  it("keeps each account's hour to itself", async () => {
    const { sqlite, db } = await seed();
    addAccount(sqlite, { id: "acc_2", currency: "usd" });
    for (let i = 0; i <= INTELLIGENCE_REPORT_HOURLY_LIMIT; i++)
      await generateMonthlyReport(ENV, db, "acc_1", "2026-10", NOW);
    expect(await generateMonthlyReport(ENV, db, "acc_2", "2026-10", NOW)).toMatchObject({
      ok: true,
    });
  });
});
