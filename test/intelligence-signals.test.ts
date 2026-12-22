import { describe, expect, it } from "vitest";

import {
  buildCustomerContextFields,
  buildDisputeSignals,
  buildEngagementSignals,
  buildRecoverySignals,
  collapseBillingObservations,
  computePaymentLatencyDriftDays,
  countBillingChanges,
  monthlyEquivalentCents,
} from "~/lib/intelligence/signals";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("monthlyEquivalentCents", () => {
  it("divides annual amounts by 12, counts a week as 52/12 and spreads interval_count", () => {
    expect(monthlyEquivalentCents(12000, 1, "year", 1)).toBe(1000);
    expect(monthlyEquivalentCents(1200, 1, "week", 1)).toBe(5200);
    // Quarterly: 3000 every three months is 1000 a month.
    expect(monthlyEquivalentCents(3000, 1, "month", 3)).toBe(1000);
  });
});

describe("countBillingChanges", () => {
  it.each([
    [
      "a seat (quantity) change, independently of plan",
      [
        { at: 1, priceId: "p1", quantity: 1, interval: "month" as const },
        { at: 2, priceId: "p1", quantity: 3, interval: "month" as const },
      ],
      { planChangeCount: 0, seatChangeCount: 1, intervalSwitchCount: 0 },
    ],
    [
      "an interval switch (annual -> monthly)",
      [
        { at: 1, priceId: "p1", quantity: 1, interval: "year" as const },
        { at: 2, priceId: "p1", quantity: 1, interval: "month" as const },
      ],
      { planChangeCount: 0, seatChangeCount: 0, intervalSwitchCount: 1 },
    ],
  ])("counts %s", (_name, history, expected) => {
    expect(countBillingChanges(history)).toEqual(expected);
  });
});

describe("collapseBillingObservations", () => {
  it("a proration credit (negative valueCents) never wins over the real charge line at the same instant", () => {
    const collapsed = collapseBillingObservations([
      { at: 2000, priceId: "old_plan", quantity: 1, interval: "month", valueCents: -2000 },
      { at: 2000, priceId: "new_plan", quantity: 1, interval: "month", valueCents: 9000 },
    ]);
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0].priceId).toBe("new_plan");
  });

  it("an upgrade invoice (proration credit + new charge, same instant) registers exactly the ONE real plan change", () => {
    const raw = [
      { at: 1000, priceId: "p1", quantity: 1, interval: "month" as const, valueCents: 5000 }, // subscription created on plan p1
      { at: 2000, priceId: "p2", quantity: 1, interval: "month" as const, valueCents: 9000 }, // upgrade invoice: new charge
      { at: 2000, priceId: "p1", quantity: 1, interval: "month" as const, valueCents: -2000 }, // upgrade invoice: proration credit for p1
    ];
    const result = countBillingChanges(collapseBillingObservations(raw));
    expect(result).toEqual({ planChangeCount: 1, seatChangeCount: 0, intervalSwitchCount: 0 });
  });
});

describe("computePaymentLatencyDriftDays", () => {
  it("returns null when due/paid dates are missing entirely", () => {
    expect(
      computePaymentLatencyDriftDays([
        { dueAt: null, paidAt: null },
        { dueAt: null, paidAt: 1 },
      ]),
    ).toBeNull();
  });

  it("is negative when payments trend earlier (improving)", () => {
    const base = new Date("2026-01-01T00:00:00.000Z").getTime();
    const invoices = [
      { dueAt: base, paidAt: base + 10 * DAY_MS },
      { dueAt: base + 30 * DAY_MS, paidAt: base + 30 * DAY_MS + 10 * DAY_MS },
      { dueAt: base + 60 * DAY_MS, paidAt: base + 60 * DAY_MS },
      { dueAt: base + 90 * DAY_MS, paidAt: base + 90 * DAY_MS },
    ];
    expect(computePaymentLatencyDriftDays(invoices)).toBeLessThan(0);
  });
});

describe("buildRecoverySignals", () => {
  it("is an honest all-zero/null for a customer with no failed-payment history", () => {
    expect(buildRecoverySignals([])).toEqual({
      failedPaymentCount: 0,
      recoveredCount: 0,
      avgDaysToRecover: null,
    });
  });

  it("counts recovered vs total and averages days-to-recover over recovered rows only", () => {
    const result = buildRecoverySignals([
      { status: "recovered", daysToRecover: 2 },
      { status: "recovered", daysToRecover: 4 },
      { status: "active", daysToRecover: null },
    ]);
    expect(result).toEqual({ failedPaymentCount: 3, recoveredCount: 2, avgDaysToRecover: 3 });
  });
});

describe("buildDisputeSignals", () => {
  it("splits won vs lost", () => {
    expect(
      buildDisputeSignals([
        { state: "resolved_won" },
        { state: "resolved_lost" },
        { state: "pending_review" },
      ]),
    ).toEqual({ disputeCount: 3, wonCount: 1, lostCount: 1 });
  });
});

describe("buildEngagementSignals", () => {
  it("counts opens/clicks and finds the most recent engagement", () => {
    const result = buildEngagementSignals([
      { eventType: "open", occurredAt: 100 },
      { eventType: "click", occurredAt: 300 },
      { eventType: "open", occurredAt: 200 },
    ]);
    expect(result).toEqual({ openCount: 2, clickCount: 1, lastEngagedAtMs: 300 });
  });
});

describe("buildCustomerContextFields (orchestrator)", () => {
  const now = new Date("2026-07-19T00:00:00.000Z").getTime();
  const since = new Date("2026-01-01T00:00:00.000Z").getTime();

  it("combines every sub-signal for an active, engaged customer", () => {
    const result = buildCustomerContextFields({
      customerSinceMs: since,
      nowMs: now,
      activeSubscriptions: [
        {
          priceId: "p1",
          productName: "Pro",
          quantity: 2,
          interval: "month",
          intervalCount: 1,
          unitAmountCents: 3000,
        },
      ],
      billingHistory: [
        { at: since, priceId: "p0", quantity: 1, interval: "month", valueCents: 3000 },
        {
          at: since + 30 * DAY_MS,
          priceId: "p1",
          quantity: 2,
          interval: "month",
          valueCents: 6000,
        },
      ],
      invoiceHistory: [],
      refundCount: 1,
      disputeCount: 0,
      recoveryRows: [{ status: "recovered", daysToRecover: 3 }],
      disputeRows: [],
      engagementRows: [{ eventType: "click", occurredAt: 500 }],
    });

    expect(result.mrrContributionCents).toBe(6000);
    expect(result.activeSubscriptionsCount).toBe(1);
    expect(result.currentPlanName).toBe("Pro");
    expect(result.planChangeCount).toBe(1);
    expect(result.refundCount).toBe(1);
    expect(result.paymentLatencyDriftDays).toBeNull();
    expect(result.recoverySignals).toEqual({
      failedPaymentCount: 1,
      recoveredCount: 1,
      avgDaysToRecover: 3,
    });
    expect(result.engagementSignals.clickCount).toBe(1);
  });
});
