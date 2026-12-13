import { describe, expect, it } from "vitest";

import { accounts, failedPayments, recoverySteps } from "~/db/schema";
import { buildPaymentsCsv } from "~/lib/recovery/payments-csv";
import { type FailedPaymentRow } from "~/lib/recovery/queries.server";
import { countStepsForFailedPayments } from "~/lib/recovery/step-queries.server";

import { createInMemoryDb, runStatement } from "./helpers/inmemory-db";

// The CSV export builder, and the per-payment step counts it uses.

function fakeRow(overrides: Partial<FailedPaymentRow> = {}): FailedPaymentRow {
  return {
    id: "dfp_1",
    stripeEventId: "evt_1",
    stripeInvoiceId: "inv_1",
    stripeCustomerId: "cus_1",
    customerEmail: "jordan@example.com",
    customerName: "Jordan Lee",
    amountCents: 4999,
    currency: "usd",
    declineCode: "insufficient_funds",
    declineCategory: "soft",
    planName: "Growth",
    customerSince: null,
    status: "active",
    detectedAt: new Date("2026-07-01T00:00:00.000Z"),
    resolvedAt: null,
    notes: null,
    cardBrand: null,
    cardCountry: null,
    cardFunding: null,
    networkAdviceCode: null,
    networkDeclineCode: null,
    deletedAt: null,
    processor: null,
    processorPaymentId: null,
    processorCustomerId: null,
    subscriptionStart: null,
    subscriptionId: null,
    customerAgeDays: null,
    accountId: "acc_1",
    stripeConnectionId: null,
    isRenewalNoise: false,
    kind: "invoice",
    stripePaymentLinkId: null,
    refundSignalAt: null,
    refundSignalCents: null,
    disputeSignalAt: null,
    ...overrides,
  };
}

const EXPORT_HEADER =
  "Customer Name,Email,Plan,Type,Amount,Currency,Decline Category,Decline Code,Status,Steps Executed,Total Steps,Detected At,Resolved At,Notes";

describe("buildPaymentsCsv", () => {
  it("writes the 14 columns in the export's order", () => {
    const csv = buildPaymentsCsv([fakeRow()]);
    const lines = csv.split("\r\n");
    expect(lines).toEqual([expect.any(String), expect.any(String), ""]);
    expect(lines[0]).toBe(EXPORT_HEADER);
    expect(lines[0].split(",")).toHaveLength(14);
  });

  it("writes 0 and 0 for a payment with no steps, and blanks for no resolution or notes", () => {
    const csv = buildPaymentsCsv([fakeRow()]);
    expect(csv.split("\r\n")[1]).toBe(
      "Jordan Lee,jordan@example.com,Growth,Subscription or invoice,49.99,USD,soft,insufficient_funds,active,0,0,2026-07-01T00:00:00.000Z,,",
    );
  });

  it("writes the amount in whole units of its currency: 5,000 yen is 5000, not 50.00", () => {
    const csv = buildPaymentsCsv([fakeRow({ amountCents: 5000, currency: "jpy" })]);
    expect(csv.split("\r\n")[1]).toContain(",5000,JPY,");
  });
});

describe("buildPaymentsCsv for one-time payments", () => {
  it("names the kind, and says so in the Email column when the payment has no customer email", () => {
    const csv = buildPaymentsCsv([
      fakeRow({ kind: "checkout", customerEmail: "", customerName: null, planName: null }),
    ]);
    expect(csv.split("\r\n")[1]).toBe(
      ",No customer email,,Checkout payment,49.99,USD,soft,insufficient_funds,active,0,0,2026-07-01T00:00:00.000Z,,",
    );
  });
});

describe("countStepsForFailedPayments", () => {
  function seed() {
    const { sqlite, db } = createInMemoryDb();
    runStatement(sqlite, db.insert(accounts).values({ id: "acc_1", name: "Mine" }));
    runStatement(sqlite, db.insert(accounts).values({ id: "acc_2", name: "Theirs" }));
    const payment = (id: string, accountId: string) =>
      runStatement(
        sqlite,
        db.insert(failedPayments).values({
          id,
          accountId,
          stripeEventId: `evt_${id}`,
          stripeInvoiceId: `in_${id}`,
          stripeCustomerId: `cus_${id}`,
          customerEmail: "customer@example.com",
          amountCents: 4999,
          currency: "usd",
          declineCategory: "soft",
          status: "active",
          detectedAt: new Date("2026-07-01T00:00:00.000Z"),
        }),
      );
    let n = 0;
    const step = (failedPaymentId: string, accountId: string, executed: boolean, deleted = false) =>
      runStatement(
        sqlite,
        db.insert(recoverySteps).values({
          id: `st_${n++}`,
          failedPaymentId,
          accountId,
          stepType: "email",
          scheduledAt: new Date("2026-07-02T00:00:00.000Z"),
          executedAt: executed ? new Date("2026-07-02T00:00:00.000Z") : null,
          deletedAt: deleted ? new Date("2026-07-05T00:00:00.000Z") : null,
        }),
      );
    payment("fp_a", "acc_1");
    payment("fp_b", "acc_1");
    payment("fp_x", "acc_2");
    step("fp_a", "acc_1", true);
    step("fp_a", "acc_1", true);
    step("fp_a", "acc_1", false);
    step("fp_a", "acc_1", true, true);
    step("fp_x", "acc_2", true);
    return db;
  }

  it("counts executed and total steps per payment, skipping deleted steps", async () => {
    const counts = await countStepsForFailedPayments(seed(), "acc_1", ["fp_a", "fp_b"]);
    expect(counts.get("fp_a")).toEqual({ executed: 2, total: 3 });
    expect(counts.get("fp_b")).toBeUndefined();
  });

  it("never counts another account's steps, even for an id that is asked for", async () => {
    const counts = await countStepsForFailedPayments(seed(), "acc_1", ["fp_a", "fp_x"]);
    expect(counts.get("fp_x")).toBeUndefined();
    expect(counts.get("fp_a")).toEqual({ executed: 2, total: 3 });
  });
});
