import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PaymentActionBar, PaymentFactPanels } from "~/components/payment-detail-parts";

// The payment page's Stripe links and fact rows for each kind of failed payment.

const base = {
  kind: "invoice",
  stripeInvoiceId: "in_1",
  stripeCustomerId: "cus_1",
  customerEmail: "j@example.com",
  declineCategory: "soft",
  declineCode: null,
  customerSince: null,
  resolvedAt: null,
  status: "active",
  processorPaymentId: null,
};

type Payment = Parameters<typeof PaymentActionBar>[0]["failedPayment"];

function bar(overrides: Record<string, unknown>, livemode = true, isDemo = false) {
  return renderToStaticMarkup(
    createElement(PaymentActionBar, {
      isDemo,
      actionsVisible: false,
      visibleActions: [],
      busy: false,
      pressedIntent: null,
      demoReasonId: "why",
      failedPayment: { ...base, ...overrides } as unknown as Payment,
      livemode,
    }),
  );
}

function facts(overrides: Record<string, unknown>) {
  return renderToStaticMarkup(
    createElement(PaymentFactPanels, {
      failedPayment: { ...base, ...overrides } as never,
      steps: [],
      recovery: null,
      previousFailures: [],
      nowMs: 0,
    }),
  );
}

describe("the payment page's Stripe links", () => {
  it("opens the invoice and the customer for a subscription invoice", () => {
    const html = bar({});
    expect(html).toContain('href="https://dashboard.stripe.com/invoices/in_1"');
    expect(html).toContain('href="https://dashboard.stripe.com/customers/cus_1"');
    expect(html).toContain("View invoice in Stripe");
  });

  it("opens the payment, not an invoice, for a one-time payment, and in /test/ for a test connection", () => {
    const html = bar({ kind: "checkout", stripeInvoiceId: "pi_9" }, false);
    expect(html).toContain('href="https://dashboard.stripe.com/test/payments/pi_9"');
    expect(html).toContain('href="https://dashboard.stripe.com/test/customers/cus_1"');
    expect(html).toContain("View payment in Stripe");
    expect(html).not.toContain("/invoices/");
  });

  it("offers no customer link for a guest, live or in the demo", () => {
    for (const html of [
      bar({ kind: "payment", stripeInvoiceId: "pi_9", stripeCustomerId: "" }),
      bar({ kind: "payment", stripeInvoiceId: "pi_9", stripeCustomerId: "" }, true, true),
    ]) {
      expect(html).toContain("View payment in Stripe");
      expect(html).not.toContain("View customer in Stripe");
    }
  });
});

describe("the payment page's facts", () => {
  it("says the kind, what Foxhound does about it and which id it is", () => {
    const html = facts({ kind: "hand_paid_invoice" });
    expect(html).toContain("Invoice paid by hand");
    expect(html).toContain("Emails the customer a link to pay");
    expect(html).toContain("Invoice ID");
    expect(facts({})).toContain("Retries the card and emails the customer");
  });

  it("shows a one-time payment's id, the payment that paid it, and a guest as a guest", () => {
    const html = facts({
      kind: "payment",
      stripeInvoiceId: "pi_1",
      processorPaymentId: "pi_2",
      stripeCustomerId: "",
    });
    expect(html).toContain("Payment ID");
    expect(html).toContain("Paid by payment");
    expect(html).toContain("Guest, no Stripe customer");
    expect(html).not.toContain("Customer ID");
    expect(
      facts({ kind: "payment", stripeInvoiceId: "pi_1", processorPaymentId: "pi_1" }),
    ).not.toContain("Paid by payment");
  });

  it("says plainly that no email can be sent when the payment has no customer email", () => {
    expect(facts({ kind: "payment", stripeInvoiceId: "pi_1", customerEmail: "" })).toContain(
      "No customer email on this payment, so no email can be sent.",
    );
    expect(facts({})).toContain("No emails sent yet");
  });
});
