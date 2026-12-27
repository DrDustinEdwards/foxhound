import { describe, expect, it } from "vitest";

import { DECLINE_CATEGORIES } from "~/lib/constants";
import { DEMO_ACCOUNT_ID } from "~/lib/demo/constants";
import { seedDemoAccount } from "~/lib/demo/seed";
import { recoveredPayments } from "~/db";
import { getRecoveryDashboardWindow } from "~/lib/dashboard/recovery-window.server";
import { RECOVERY_RANGES } from "~/lib/dashboard/recovery-window";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addFailedPayment } from "./helpers/seed";

const DAY_MS = 24 * 60 * 60 * 1000;

const now = new Date("2026-07-21T00:00:00.000Z");

async function seededDb() {
  const { db, sqlite } = createInMemoryDb();
  await seedDemoAccount(db, now);
  return { db, sqlite };
}

describe("getRecoveryDashboardWindow over the seeded demo", () => {
  it("shapes a 30d window", async () => {
    const { db } = await seededDb();
    const w = await getRecoveryDashboardWindow(db, DEMO_ACCOUNT_ID, "30d", now.getTime());

    expect(w.rangeLabel).toBe("30d");
    expect(w.rangeDays).toBe(30);
    expect(w.recoveryRateDaily).toHaveLength(30);
    expect(w.activeWinbacksCount).toBeGreaterThan(0);
    expect(w.upcomingSteps.length).toBeGreaterThan(0);
    expect(w.recentPayments.length).toBeLessThanOrEqual(8);
    expect(w.connection).not.toBeNull();
    expect(w.webhookHealth?.tone).toBe("success");

    for (const p of w.emailCategoryPerformance) {
      expect(p.openRatePct).toBeGreaterThanOrEqual(0);
      expect(p.openRatePct).toBeLessThanOrEqual(100);
    }
    for (const series of Object.values(w.categorySparkline)) {
      expect(series).toHaveLength(30);
    }
  });
});

describe("getRecoveryDashboardWindow: the account's currency", () => {
  it("carries it for the figures with no money yet, so they read zero in it", async () => {
    const { db, sqlite } = createInMemoryDb();
    addAccount(sqlite, { id: "acct_yen", currency: "JPY" });
    const w = await getRecoveryDashboardWindow(db, "acct_yen", "30d", now.getTime());
    expect(w.recoveredRevenue).toEqual([]);
    expect(w.currency).toBe("jpy");
  });
});

describe("getRecoveryDashboardWindow: single-cohort recovery-rate math", () => {
  // Total and recovered come from one cohort, so a rate never exceeds 100%.
  it("recovered never exceeds total, per category and overall, and recoveryRatePct never exceeds 100, across every range", async () => {
    const { db } = await seededDb();
    for (const range of RECOVERY_RANGES) {
      const w = await getRecoveryDashboardWindow(db, DEMO_ACCOUNT_ID, range, now.getTime());

      expect(w.recoveredCount).toBeLessThanOrEqual(w.totalFailedCount);
      if (w.recoveryRatePct !== null) {
        expect(w.recoveryRatePct).toBeGreaterThanOrEqual(0);
        expect(w.recoveryRatePct).toBeLessThanOrEqual(100);
      }

      for (const category of DECLINE_CATEGORIES) {
        const stat = w.categoryStats[category];
        if (!stat) continue;
        expect(stat.recovered, `${range} ${category}: recovered <= total`).toBeLessThanOrEqual(
          stat.total,
        );
      }

      if (w.bestCategory) {
        expect(w.bestCategory.rate).toBeGreaterThanOrEqual(0);
        expect(w.bestCategory.rate).toBeLessThanOrEqual(100);
      }
    }
  });
});

describe("getRecoveryDashboardWindow: daily trend shares the headline's cohort", () => {
  it("recoveries of failures detected before the window never push the daily cumulative rate above 100%, even when they land inside it", async () => {
    const { db, sqlite } = await seededDb();
    const range = "7d";
    const oldDetectedAt = new Date(now.getTime() - 40 * DAY_MS);
    const recoveredInsideWindow = new Date(now.getTime() - 2 * DAY_MS);

    for (let i = 0; i < 8; i++) {
      const id = `test_stale_cohort_failure_${i}`;
      addFailedPayment(sqlite, {
        id,
        accountId: DEMO_ACCOUNT_ID,
        status: "recovered",
        detectedAt: oldDetectedAt,
        resolvedAt: recoveredInsideWindow,
      });
      await db.insert(recoveredPayments).values({
        id: `test_stale_cohort_recovery_${i}`,
        failedPaymentId: id,
        recoveredAt: recoveredInsideWindow,
        amountCents: 1000,
        currency: "usd",
        recoveryMethod: "foxhound_retry",
        accountId: DEMO_ACCOUNT_ID,
      });
    }

    const w = await getRecoveryDashboardWindow(db, DEMO_ACCOUNT_ID, range, now.getTime());
    expect(w.recoveryRateDaily).toHaveLength(7);
    for (const point of w.recoveryRateDaily) {
      if (point.rate !== null) expect(point.rate).toBeLessThanOrEqual(100);
    }
  });
});
