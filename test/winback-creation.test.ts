import { describe, expect, it } from "vitest";

import { accounts, failedPayments, recoverySteps } from "~/db/schema";
import { classifyStripeEvent } from "~/lib/webhooks/events";
import { buildInvoluntaryStopBatch, buildWinbackStartBatch } from "~/lib/webhooks/batches";

import { commitBatch, createInMemoryDb, runStatement } from "./helpers/inmemory-db";

// Win-back creation: the classifier maps a subscription deletion to a start intent, the start batch is exactly-once per
// subscription, and the involuntary stop batch cancels recoveries once.

const now = new Date("2026-08-14T00:00:00.000Z");

function seed() {
  const { sqlite, db } = createInMemoryDb();
  runStatement(sqlite, db.insert(accounts).values({ id: "acc_1", name: "Mine" }));
  return { sqlite, db };
}

function claimFor(eventId: string) {
  return {
    stripeEventId: eventId,
    eventType: "customer.subscription.deleted",
    receivedAt: now,
    accountId: "acc_1",
    payload: { id: eventId },
  };
}

function startInput(subscriptionId: string, eventId = "evt_" + subscriptionId) {
  return {
    claim: claimFor(eventId),
    accountId: "acc_1",
    stripeConnectionId: null,
    stripeCustomerId: "cus_1",
    stripeSubscriptionId: subscriptionId,
    customerEmail: "jordan@example.com",
    customerName: "Jordan Lee",
    planName: "Growth",
    amountCents: 4900,
    currency: "usd",
    cancelReason: "cancellation_requested",
    canceledAt: now,
  };
}

function subscriptionDeletedEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: "evt_1",
    type: "customer.subscription.deleted",
    data: {
      object: {
        id: "sub_1",
        customer: "cus_1",
        cancellation_details: { reason: "cancellation_requested" },
        items: {
          data: [{ price: { unit_amount: 4900, currency: "usd", product: { name: "Growth" } } }],
        },
        ...overrides,
      },
    },
  } as never;
}

describe("the classifier maps subscription deletion to a win-back intent", () => {
  it("pulls everything reachable without a Stripe call", () => {
    const intent = classifyStripeEvent(subscriptionDeletedEvent());
    expect(intent.kind).toBe("winback_start");
    if (intent.kind !== "winback_start") throw new Error("narrowing");
    expect(intent.subscriptionId).toBe("sub_1");
    expect(intent.customerId).toBe("cus_1");
    expect(intent.cancelReason).toBe("cancellation_requested");
    expect(intent.planName).toBe("Growth");
    expect(intent.amountCents).toBe(4900);
    expect(intent.currency).toBe("usd");
  });

  it("ignores an event with no customer", () => {
    const intent = classifyStripeEvent(subscriptionDeletedEvent({ customer: null }));
    expect(intent).toEqual({ kind: "ignore", reason: "no_customer" });
  });
});

describe("exactly-once on the subscription", () => {
  it("a redelivery collapses: one sequence, one set of steps", () => {
    const { sqlite, db } = seed();
    const first = commitBatch(sqlite, buildWinbackStartBatch(db, startInput("sub_1", "evt_a")));
    expect(first.applied).toBe(true);
    // A different event id, so the guarantee has to come from the subscription key.
    const second = commitBatch(sqlite, buildWinbackStartBatch(db, startInput("sub_1", "evt_b")));
    expect(second.applied).toBe(false);
    const seqCount = sqlite
      .prepare("select count(*) as n from win_back_sequences where stripe_subscription_id = ?")
      .get("sub_1") as { n: number };
    const stepCount = sqlite.prepare("select count(*) as n from win_back_steps").get() as {
      n: number;
    };
    expect(seqCount.n).toBe(1);
    expect(stepCount.n).toBe(3);
  });
});

describe("the involuntary flip", () => {
  function seedActive(ids: string[]) {
    const { sqlite, db } = seed();
    ids.forEach((id, i) => {
      runStatement(
        sqlite,
        db.insert(failedPayments).values({
          id,
          accountId: "acc_1",
          stripeEventId: `evt_${id}`,
          stripeInvoiceId: `in_${id}`,
          stripeCustomerId: "cus_1",
          customerEmail: "c@example.com",
          amountCents: 1000,
          currency: "usd",
          declineCategory: "soft",
          status: "active",
          detectedAt: now,
        }),
      );
      runStatement(
        sqlite,
        db.insert(recoverySteps).values({
          id: `step_${id}_${i}`,
          failedPaymentId: id,
          accountId: "acc_1",
          stepType: "email_1",
          stepNumber: 1,
          scheduledAt: now,
        }),
      );
    });
    return { sqlite, db };
  }

  const stopClaim = claimFor("evt_sub");

  it("stops every active recovery for the customer and cancels their steps", () => {
    const { sqlite, db } = seedActive(["fp_a", "fp_b"]);
    expect(
      commitBatch(
        sqlite,
        buildInvoluntaryStopBatch(db, {
          claim: stopClaim,
          accountId: "acc_1",
          failedPaymentIds: ["fp_a", "fp_b"],
          now,
        }),
      ).applied,
    ).toBe(true);
    const statuses = sqlite.prepare("select status from failed_payments order by id").all() as {
      status: string;
    }[];
    expect(statuses.map((s) => s.status)).toEqual(["cancelled", "cancelled"]);
    const results = sqlite.prepare("select result from recovery_steps order by id").all() as {
      result: string | null;
    }[];
    expect(results.every((r) => r.result === "cancelled")).toBe(true);
  });

  it("a redelivered stop does not double-resolve", () => {
    const { sqlite, db } = seedActive(["fp_x"]);
    commitBatch(
      sqlite,
      buildInvoluntaryStopBatch(db, {
        claim: stopClaim,
        accountId: "acc_1",
        failedPaymentIds: ["fp_x"],
        now,
      }),
    );
    const first = sqlite
      .prepare("select resolved_at from failed_payments where id = ?")
      .get("fp_x") as {
      resolved_at: number;
    };
    const later = new Date(now.getTime() + 90 * 60 * 1000);
    commitBatch(
      sqlite,
      buildInvoluntaryStopBatch(db, {
        claim: { ...stopClaim, stripeEventId: "evt_sub_2" },
        accountId: "acc_1",
        failedPaymentIds: ["fp_x"],
        now: later,
      }),
    );
    const second = sqlite
      .prepare("select resolved_at from failed_payments where id = ?")
      .get("fp_x") as {
      resolved_at: number;
    };
    expect(second.resolved_at).toBe(first.resolved_at);
  });
});
