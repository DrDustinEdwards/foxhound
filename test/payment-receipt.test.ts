import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PaymentReceipt } from "~/components/payment-detail-parts";

// The payment page's receipt: the decline, the steps as a line, and the figures.

const AT = new Date("2026-07-18T12:00:00Z");
const NOW = AT.getTime() + 3 * 86_400_000;

const payment = {
  amountCents: 4900,
  currency: "usd",
  declineCategory: "soft",
  declineCode: "insufficient_funds",
  detectedAt: AT,
  customerAgeDays: 120,
  status: "recovered",
};

const steps = [
  { id: "s1", stepType: "retry_early", executedAt: AT, label: "Early retry" },
  { id: "s2", stepType: "email_day1", executedAt: AT, label: "Day 1 email" },
  { id: "s3", stepType: "email_day3", executedAt: null, label: "Day 3 email" },
];

const recovery = {
  amountCents: 4900,
  currency: "usd",
  attributionKind: "email_engaged",
  recoveredByStepId: "s2",
  recoveredAt: new Date(AT.getTime() + 86_400_000),
  refundedAt: null,
  disputedAt: null,
  netAmountCents: null,
  netCurrency: null,
};

function receipt(overrides: { payment?: object; recovery?: object | null; steps?: object[] }) {
  return renderToStaticMarkup(
    createElement(PaymentReceipt, {
      failedPayment: { ...payment, ...overrides.payment } as never,
      steps: (overrides.steps ?? steps) as never,
      recovery: (overrides.recovery === undefined ? recovery : overrides.recovery) as never,
      estimatedLtvCents: null,
      nowMs: NOW,
    }),
  );
}

describe("the payment page's receipt", () => {
  it("leads a recovered payment with what came back, how, and the step credited", () => {
    const html = receipt({});
    expect(html).toContain("Recovered");
    expect(html).toContain("$49.00");
    expect(html).toContain("Email engaged");
    expect(html).toContain("Credited to Day 1 email");
    expect(html).toContain("insufficient_funds");
  });

  it("marks the step that recovered it and dims the step that never ran", () => {
    const cells = receipt({}).match(/<span[^>]*data-(?:seg|won|after)[^>]*>/g) ?? [];
    expect(cells).toHaveLength(3);
    expect(cells[0]).not.toContain("data-won");
    expect(cells[1]).toContain("data-won");
    expect(cells[2]).toContain("data-after");
  });

  it("says Stripe's own recovery is free", () => {
    const html = receipt({
      recovery: { ...recovery, attributionKind: "stripe_baseline", recoveredByStepId: null },
    });
    expect(html).toContain("Stripe baseline - FREE");
  });

  it("says a refunded recovery was refunded and does not show it as a gain", () => {
    const html = receipt({ recovery: { ...recovery, refundedAt: AT } });
    expect(html).toContain("Refunded");
    expect(html).not.toContain('class="fh-success"');
  });

  it("shows an open payment's amount with no recovery, its coming step dim", () => {
    const html = receipt({ payment: { status: "active" }, recovery: null });
    expect(html).toContain("Amount");
    expect(html).not.toContain("Recovered by");
    expect(html.match(/data-after=""/g)).toHaveLength(1);
    expect(html).not.toContain("data-won");
  });

  it("shows the net once Stripe's fees are known", () => {
    const html = receipt({
      recovery: { ...recovery, netAmountCents: 4728, netCurrency: "usd" },
    });
    expect(html).toContain("$47.28 after Stripe fees");
  });
});
