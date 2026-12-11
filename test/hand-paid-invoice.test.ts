import type Stripe from "stripe";
import { describe, expect, it } from "vitest";

import { payInvoiceWithClient, type RetryStepContext } from "~/lib/engine/retry-step";
import { toEmailContext, type DueStepRow } from "~/lib/cron/due-steps";
import { buildPrompts, passesQualityGate } from "~/lib/recovery/email-generation";
import { buildTemplateEmail, HAND_PAID_COPY, ONE_TIME_COPY } from "~/lib/recovery/email-template";
import {
  chargedByFoxhound,
  isOneTimePayment,
  KIND_CHECKOUT,
  KIND_HAND_PAID_INVOICE,
  KIND_INVOICE,
  KIND_PAYMENT,
} from "~/lib/recovery/payment-kind";
import { isEmailStep, isRetryStep, planRecoverySteps } from "~/lib/recovery/schedule";
import { classifyStripeEvent } from "~/lib/webhooks/events";

function invoiceFailed(object: Record<string, unknown>): Stripe.Event {
  return {
    id: "evt_1",
    type: "invoice.payment_failed",
    account: "acct_1",
    data: { object: { id: "in_1", amount_due: 5000, currency: "usd", ...object } },
  } as unknown as Stripe.Event;
}

describe("an invoice the customer pays by hand", () => {
  it("is taken in as Foxhound's from the first failure, whatever next attempt the event carries", () => {
    const intent = classifyStripeEvent(
      invoiceFailed({ collection_method: "send_invoice", next_payment_attempt: 1_800_000_000 }),
    );
    expect(intent.kind).toBe("intake");
    if (intent.kind !== "intake") return;
    expect(intent.paymentKind).toBe(KIND_HAND_PAID_INVOICE);
    expect(intent.stripeGaveUp).toBe(true);
    expect(intent.amountCents).toBe(5000);
  });

  it("leaves an invoice Stripe charges by itself as the retried kind, waiting while Stripe still retries", () => {
    const intent = classifyStripeEvent(
      invoiceFailed({
        collection_method: "charge_automatically",
        next_payment_attempt: 1_800_000_000,
      }),
    );
    expect(intent.kind).toBe("intake");
    if (intent.kind !== "intake") return;
    expect(intent.paymentKind).toBe(KIND_INVOICE);
    expect(intent.stripeGaveUp).toBe(false);
  });

  it("an invoice that says neither way of collecting is ignored, as it always was", () => {
    expect(classifyStripeEvent(invoiceFailed({}))).toEqual({
      kind: "ignore",
      reason: "not_charged_automatically",
    });
  });

  it("plans emails only: the same email steps at the same times, and no retry", () => {
    const base = {
      failedPaymentId: "fp_1",
      accountId: "acc_1",
      declineCategory: "soft" as const,
      detectedAt: new Date("2026-07-01T00:00:00.000Z"),
    };
    const full = planRecoverySteps(base);
    const emailsOnly = planRecoverySteps({ ...base, emailsOnly: true });
    expect(full.some((s) => isRetryStep(s.stepType))).toBe(true);
    expect(emailsOnly.length).toBeGreaterThan(0);
    expect(emailsOnly.every((s) => isEmailStep(s.stepType))).toBe(true);
    expect(emailsOnly.map((s) => [s.stepType, s.scheduledAt.getTime()])).toEqual(
      full.filter((s) => isEmailStep(s.stepType)).map((s) => [s.stepType, s.scheduledAt.getTime()]),
    );
  });

  it("is never charged by Foxhound, even on a path that reaches the charge", async () => {
    let paid = 0;
    const stripe = {
      invoices: {
        retrieve: async () => ({
          status: "open",
          next_payment_attempt: null,
          collection_method: "send_invoice",
        }),
        pay: async () => {
          paid += 1;
          return { status: "paid" };
        },
      },
    } as unknown as Stripe;
    const attempt = await payInvoiceWithClient(stripe, {
      stepId: "step_1",
      invoiceId: "in_1",
    } as RetryStepContext);
    expect(attempt).toEqual({ handPaid: true });
    expect(paid).toBe(0);
  });

  it("gets its own email, which asks the customer to pay the invoice and passes the quality gate", () => {
    const copy = buildTemplateEmail({
      merchantName: "Teamflow",
      declineCategory: HAND_PAID_COPY,
      amountFormatted: "$50.00",
      updateUrl: "https://foxhoundapp.com/e/c/tok123",
    });
    expect(passesQualityGate(copy)).toBe(true);
    expect(`${copy.subject} ${copy.bodyHtml}`).toContain("invoice");
    expect(copy.bodyHtml).toContain("$50.00");
    expect(copy.bodyHtml).toContain("https://foxhoundapp.com/e/c/tok123");
  });
});

describe("payment kinds", () => {
  it("only an invoice Stripe charges by itself is ever charged by Foxhound", () => {
    expect(chargedByFoxhound(KIND_INVOICE)).toBe(true);
    for (const kind of [KIND_HAND_PAID_INVOICE, KIND_CHECKOUT, KIND_PAYMENT]) {
      expect(chargedByFoxhound(kind)).toBe(false);
    }
  });

  it("one-time payments are the two kinds with no invoice", () => {
    expect(
      [KIND_INVOICE, KIND_HAND_PAID_INVOICE, KIND_CHECKOUT, KIND_PAYMENT].filter(isOneTimePayment),
    ).toEqual([KIND_CHECKOUT, KIND_PAYMENT]);
  });
});

describe("the email about a failed one-time payment", () => {
  const input = {
    merchantName: "Teamflow",
    declineCategory: ONE_TIME_COPY,
    amountFormatted: "$20.00",
    updateUrl: "https://foxhoundapp.com/e/c/tok123",
  };

  it("says the payment did not go through and where to finish it, with nothing about a subscription or a retry", () => {
    const copy = buildTemplateEmail(input);
    expect(passesQualityGate(copy)).toBe(true);
    expect(copy.bodyHtml).toContain("$20.00");
    expect(copy.bodyHtml).toContain("https://foxhoundapp.com/e/c/tok123");
    expect(copy.bodyHtml).toContain("already paid another way");
    expect(`${copy.subject} ${copy.bodyHtml}`).not.toMatch(
      /subscription|retry|invoice|update your/i,
    );
  });

  it("is the same whichever step sends it: no step's dunning copy leaks in", () => {
    const first = buildTemplateEmail({ ...input, stepType: "email_day1" });
    const last = buildTemplateEmail({ ...input, stepType: "email_day7" });
    expect(last).toEqual(first);
  });

  it("frames the written email the same way", () => {
    const { system, user } = buildPrompts({
      ...input,
      stepType: "email_day1",
      merchant: {},
    } as never);
    expect(`${system} ${user}`).toContain("one-time payment");
  });

  it("is chosen from the payment's kind, not its decline category", () => {
    const row = (kind: string | undefined) =>
      toEmailContext({ kind, declineCategory: "soft", connection: null } as unknown as DueStepRow)
        .declineCategory;
    expect(row("payment")).toBe(ONE_TIME_COPY);
    expect(row("checkout")).toBe(ONE_TIME_COPY);
    expect(row("hand_paid_invoice")).toBe(HAND_PAID_COPY);
    expect(row("invoice")).toBe("soft");
    expect(row(undefined)).toBe("soft");
  });
});
