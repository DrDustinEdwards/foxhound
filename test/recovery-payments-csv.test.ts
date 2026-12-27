import { describe, expect, it } from "vitest";

import { recoverySteps } from "~/db/schema";
import { buildPaymentsCsv } from "~/lib/recovery/payments-csv";
import { type FailedPaymentRow } from "~/lib/recovery/queries.server";
import { countStepsForFailedPayments } from "~/lib/recovery/step-queries.server";

import { addAccount, addFailedPayment } from "./helpers/seed";
import { createInMemoryDb, runStatement } from "./helpers/inmemory-db";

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
  it("writes the header and a row, with 0 and 0 for no steps and blanks for no resolution or notes", () => {
    expect(buildPaymentsCsv([fakeRow()]).split("\r\n")).toEqual([
      EXPORT_HEADER,
      "Jordan Lee,jordan@example.com,Growth,Subscription or invoice,49.99,USD,soft,insufficient_funds,active,0,0,2026-07-01T00:00:00.000Z,,",
      "",
    ]);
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
  it("counts executed and total steps per payment, skipping deleted steps and other accounts", async () => {
    const { sqlite, db } = createInMemoryDb();
    addAccount(sqlite, { id: "acc_1" });
    addAccount(sqlite, { id: "acc_2" });
    addFailedPayment(sqlite, { id: "fp_a", accountId: "acc_1" });
    addFailedPayment(sqlite, { id: "fp_b", accountId: "acc_1" });
    addFailedPayment(sqlite, { id: "fp_x", accountId: "acc_2" });
    let n = 0;
    const step = (failedPaymentId: string, accountId: string, executed: boolean, deleted = false) =>
      runStatement(
        sqlite,
        db.insert(recoverySteps).values({
          id: `st_${n++}`,
          failedPaymentId,
          accountId,
          stepType: "email",
          scheduledAt: new Date(1000),
          executedAt: executed ? new Date(2000) : null,
          deletedAt: deleted ? new Date(3000) : null,
        }),
      );
    step("fp_a", "acc_1", true);
    step("fp_a", "acc_1", true);
    step("fp_a", "acc_1", false);
    step("fp_a", "acc_1", true, true);
    step("fp_x", "acc_2", true);

    const counts = await countStepsForFailedPayments(db, "acc_1", ["fp_a", "fp_b", "fp_x"]);
    expect([...counts]).toEqual([["fp_a", { executed: 2, total: 3 }]]);
  });
});
