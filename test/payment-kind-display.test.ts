import { describe, expect, it } from "vitest";

import { countFailuresByCustomer } from "~/lib/recovery/dashboard-queries.server";
import {
  customerLine,
  kindLine,
  paymentKindLabel,
  recoveryPlanWords,
  stripeCustomerUrl,
  stripePaymentIdLabel,
  stripePaymentLinkLabel,
  stripePaymentUrl,
} from "~/lib/recovery/payment-kind";
import { accounts, failedPayments } from "~/db/schema";
import { buildSlackPayload } from "~/lib/notify/slack.server";

import { createInMemoryDb } from "./helpers/inmemory-db";

// What each screen says about a failed payment of each kind.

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

  it("labels the link and the id by invoice or payment", () => {
    expect(stripePaymentLinkLabel("hand_paid_invoice")).toBe("View invoice in Stripe");
    expect(stripePaymentLinkLabel("checkout")).toBe("View payment in Stripe");
    expect(stripePaymentIdLabel("invoice")).toBe("Invoice ID");
    expect(stripePaymentIdLabel("payment")).toBe("Payment ID");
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

  it("links a customer, in test mode under /test/, and never a guest", () => {
    expect(stripeCustomerUrl("cus_1", true)).toBe("https://dashboard.stripe.com/customers/cus_1");
    expect(stripeCustomerUrl("cus_1", false)).toBe(
      "https://dashboard.stripe.com/test/customers/cus_1",
    );
    expect(stripeCustomerUrl("", true)).toBeNull();
  });
});

describe("a guest has no customer id", () => {
  it("is not counted as one customer's repeat failures", async () => {
    const { db } = createInMemoryDb();
    await db.insert(accounts).values({ id: "acc_1", name: "Acme" });
    const row = (id: string, customer: string) => ({
      id,
      accountId: "acc_1",
      stripeEventId: `evt_${id}`,
      stripeInvoiceId: `pi_${id}`,
      stripeCustomerId: customer,
      customerEmail: "",
      kind: "payment",
      amountCents: 100,
      currency: "usd",
      declineCategory: "soft",
      status: "active",
      detectedAt: new Date("2026-11-20T00:00:00.000Z"),
    });
    await db.insert(failedPayments).values([row("a", ""), row("b", ""), row("c", "cus_1")]);
    expect(await countFailuresByCustomer(db, "acc_1", ["", "cus_1"])).toEqual({ cus_1: 1 });
    expect(await countFailuresByCustomer(db, "acc_1", [""])).toEqual({});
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
