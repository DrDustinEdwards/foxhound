import { describe, expect, it } from "vitest";

import { countFailuresByCustomer } from "~/lib/recovery/dashboard-queries.server";
import {
  customerLine,
  kindLine,
  paymentKindLabel,
  recoveryPlanWords,
  stripePaymentUrl,
} from "~/lib/recovery/payment-kind";
import { buildSlackPayload } from "~/lib/notify/slack.server";

import { addAccount, addFailedPayment } from "./helpers/seed";
import { createInMemoryDb } from "./helpers/inmemory-db";

describe("payment kind wording", () => {
  it("names a known kind by its label, a Payment Link's checkout as one, and an unknown kind as itself", () => {
    const label = (kind: string, stripePaymentLinkId: string | null = null) =>
      paymentKindLabel({ kind, stripePaymentLinkId });
    expect(label("payment")).toBe("One-time payment");
    expect(label("checkout")).toBe("Checkout payment");
    expect(label("checkout", "plink_1")).toBe("Payment Link payment");
    expect(label("later_kind")).toBe("later_kind");
    expect(kindLine({ kind: "invoice", stripePaymentLinkId: null })).toBeNull();
    expect(kindLine({ kind: "checkout", stripePaymentLinkId: "plink_1" })).toBe(
      "Payment Link payment",
    );
  });

  it("says retries only for an invoice Stripe charges itself", () => {
    expect(recoveryPlanWords("invoice")).toBe("Retries the card and emails the customer");
    for (const kind of ["hand_paid_invoice", "checkout", "payment"]) {
      expect(recoveryPlanWords(kind)).toBe("Emails the customer a link to pay");
    }
  });

  it("names the customer by name, then email, then plainly as unknown", () => {
    expect(customerLine("Jordan", "j@example.com")).toBe("Jordan");
    expect(customerLine(null, "j@example.com")).toBe("j@example.com");
    expect(customerLine(null, "")).toBe("Unknown customer");
  });
});

describe("Stripe Dashboard links", () => {
  it("opens an invoice for the invoice kinds and the payment for the one-time kinds", () => {
    expect(stripePaymentUrl({ kind: "invoice", stripeInvoiceId: "in_1" }, true)).toBe(
      "https://dashboard.stripe.com/invoices/in_1",
    );
    expect(stripePaymentUrl({ kind: "hand_paid_invoice", stripeInvoiceId: "in_2" }, true)).toBe(
      "https://dashboard.stripe.com/invoices/in_2",
    );
    expect(stripePaymentUrl({ kind: "checkout", stripeInvoiceId: "pi_1" }, true)).toBe(
      "https://dashboard.stripe.com/payments/pi_1",
    );
    expect(stripePaymentUrl({ kind: "payment", stripeInvoiceId: "pi_2" }, false)).toBe(
      "https://dashboard.stripe.com/test/payments/pi_2",
    );
  });
});

describe("a guest has no customer id", () => {
  it("is not counted as one customer's repeat failures", async () => {
    const { sqlite, db } = createInMemoryDb();
    addAccount(sqlite);
    for (const [id, stripeCustomerId] of [
      ["a", ""],
      ["b", ""],
      ["c", "cus_1"],
    ])
      addFailedPayment(sqlite, { id, stripeCustomerId, customerEmail: "", kind: "payment" });
    expect(await countFailuresByCustomer(db, "acct_1", ["", "cus_1"])).toEqual({ cus_1: 1 });
    expect(await countFailuresByCustomer(db, "acct_1", [""])).toEqual({});
  });
});

describe("the Slack line", () => {
  it("leaves the brackets off when there is no customer email", () => {
    const base = {
      type: "email_sent" as const,
      stepType: "email_day3",
      customerName: "Jordan",
      amount: "$25.00",
    };
    expect(buildSlackPayload({ ...base, customerEmail: "j@example.com" }).text).toContain(
      "Customer: Jordan (j@example.com)",
    );
    expect(buildSlackPayload({ ...base, customerEmail: "" }).text).toContain("Customer: Jordan\n");
  });
});
