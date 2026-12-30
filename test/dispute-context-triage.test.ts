import type Stripe from "stripe";
import { describe, expect, it } from "vitest";

import { fetchDisputeContextWith } from "~/lib/disputes/context.server";
import { createdNotice } from "~/lib/disputes/notices";
import {
  calculateTriage,
  contextEvidenceFields,
  emptyDisputeContext,
  humanCardCheck,
} from "~/lib/disputes/triage";

const day = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

function pages<T>(items: T[]) {
  return {
    async *[Symbol.asyncIterator]() {
      yield* items;
    },
  };
}

function fakeStripe(
  overrides: {
    chargeThrows?: boolean;
    listThrows?: boolean;
    noBillingDetails?: boolean;
    oneTime?: boolean;
  } = {},
) {
  return {
    customers: {
      retrieve: async () => ({ id: "cus_1", name: "Morgan Patel", email: "morgan@example.com" }),
    },
    disputes: {
      retrieve: async () => ({
        id: "dp_1",
        smart_disputes: { status: "available" },
        evidence: {
          access_activity_log: "Read 12 chapters",
          receipt: "file_1",
          service_date: null,
        },
      }),
    },
    charges: {
      retrieve: async () => {
        if (overrides.chargeThrows) throw new Error("stripe down");
        return {
          id: "ch_disputed",
          currency: "usd",
          created: day("2026-09-01"),
          customer: "cus_1",
          payment_intent: "pi_disputed",
          description: "Ticket to the gala",
          receipt_email: overrides.noBillingDetails ? null : "payer@example.com",
          billing_details: overrides.noBillingDetails
            ? {}
            : {
                name: "Pat Payer",
                email: null,
                address: {
                  line1: "1 Main St",
                  city: "Austin",
                  state: "TX",
                  postal_code: "78701",
                  country: "US",
                },
              },
          metadata: {},
          outcome: { risk_score: 12, risk_level: "normal" },
          payment_method_details: {
            card: {
              checks: {
                address_line1_check: "pass",
                address_postal_code_check: "pass",
                cvc_check: "pass",
              },
              three_d_secure: { result: "authenticated" },
            },
          },
        };
      },
      list: ({ created }: { created: { lt: number } }) => {
        if (overrides.listThrows) throw new Error("stripe down");
        const charge = (id: string, on: string, over: object = {}) => ({
          id,
          amount: 5000,
          amount_refunded: 0,
          currency: "usd",
          status: "succeeded",
          captured: true,
          refunded: false,
          disputed: false,
          created: day(on),
          ...over,
        });
        return pages(
          [
            charge("ch_later", "2026-09-15"),
            charge("ch_disputed", "2026-09-01"),
            charge("ch_a", "2026-08-01"),
            charge("ch_euro", "2026-07-15", { currency: "eur" }),
            charge("ch_b", "2026-07-01"),
            charge("ch_refunded", "2026-06-15", { refunded: true, amount_refunded: 5000 }),
            charge("ch_part_refunded", "2026-06-01", { amount_refunded: 1000 }),
            charge("ch_also_disputed", "2026-05-15", { disputed: true }),
            charge("ch_uncaptured", "2026-05-10", { captured: false }),
            charge("ch_failed", "2026-05-01", { status: "failed" }),
          ].filter((c) => c.created < created.lt),
        );
      },
    },
    invoicePayments: {
      list: async () => ({ data: overrides.oneTime ? [] : [{ invoice: "in_disputed" }] }),
    },
    invoices: {
      retrieve: async () => ({
        id: "in_disputed",
        lines: { data: [{ description: "1 × Gold (at $50.00 / month)" }] },
        parent: {
          subscription_details: {
            subscription: {
              id: "sub_disputed",
              status: "canceled",
              description: null,
              start_date: day("2026-06-01"),
              canceled_at: null,
              items: { data: [{ price: { unit_amount: 5000 } }] },
            },
          },
        },
      }),
    },
  } as unknown as Stripe;
}

describe("dispute context and triage from Stripe", () => {
  it("reads the charge, prior charges and subscription, and recommends fighting a well-verified fraud claim", async () => {
    const context = await fetchDisputeContextWith(fakeStripe(), {
      stripeDisputeId: "dp_1",
      chargeId: "ch_disputed",
      customerId: null,
    });

    expect(context).toMatchObject({
      customerId: "cus_1",
      customerName: "Pat Payer",
      customerEmail: "payer@example.com",
      billingAddress: "1 Main St, Austin, TX 78701, US",
      avsResult: "line1:pass zip:pass",
      cvvResult: "pass",
      radarRiskScore: 12,
      threeDSecure: "authenticated",
      smartDisputesStatus: "available",
      priorChargesCount: 3,
      priorChargesTotal: 14000,
    });
    expect(context.subscriptionJson?.id).toBe("sub_disputed");
    expect(context.purchase).toBe("Gold");
    expect(context.stagedEvidence).toEqual([
      { fieldName: "access_activity_log", fieldValue: "Read 12 chapters" },
      { fieldName: "receipt", fieldValue: "file_1" },
    ]);

    const triage = calculateTriage(
      context,
      { amountCents: 5000, currency: "usd", reason: "fraudulent" },
      false,
    );
    expect(triage).toEqual({
      recommendation: "fight",
      confidence: 85,
      reasoning: "3 prior successful charges, AVS and CVV both passed.",
    });
    expect(contextEvidenceFields(context).map((f) => f.fieldName)).toEqual([
      "customer_name",
      "customer_email_address",
      "billing_address",
      "subscription_information",
    ]);

    const mail = createdNotice({
      amountCents: 5000,
      currency: "usd",
      customerLabel: "Pat Payer",
      reason: "fraudulent",
      evidenceDeadline: null,
      disputeUrl: "https://example.com/disputes/d1",
      triage,
      autoSubmit: false,
      billOverdue: false,
    });
    expect(mail.notice.body).toContain(
      "Recommendation: FIGHT (85/100). 3 prior successful charges, AVS and CVV both passed.",
    );
  });

  it("a one-time payment has its own description and no subscription, whatever else the customer has", async () => {
    const context = await fetchDisputeContextWith(fakeStripe({ oneTime: true }), {
      stripeDisputeId: "dp_1",
      chargeId: "ch_disputed",
      customerId: null,
    });
    expect(context.subscriptionJson).toBeNull();
    expect(context.purchase).toBe("Ticket to the gala");
  });

  it("an unreadable charge leaves the context empty and the intake goes on", async () => {
    const context = await fetchDisputeContextWith(fakeStripe({ chargeThrows: true }), {
      stripeDisputeId: "dp_1",
      chargeId: "ch_disputed",
      customerId: "cus_1",
    });
    expect(context.priorChargesCount).toBeNull();
    expect(context.avsResult).toBeNull();
    expect(
      calculateTriage(context, { amountCents: 3000, currency: "usd", reason: "general" }, false),
    ).toMatchObject({
      recommendation: "accept",
      reasoning: expect.stringMatching(/^Dispute amount under \$50\.00\./),
    });
  });

  it("earlier payments that could not be read are not counted as none", async () => {
    const context = await fetchDisputeContextWith(fakeStripe({ listThrows: true }), {
      stripeDisputeId: "dp_1",
      chargeId: "ch_disputed",
      customerId: null,
    });
    expect(context).toMatchObject({ priorChargesCount: null, priorChargesTotal: null });
    const fraud = { amountCents: 5000, currency: "usd", reason: "fraudulent" };
    expect(calculateTriage(context, fraud, false).reasoning).toContain("could not be read");
    expect(
      calculateTriage({ ...context, priorChargesCount: 0 }, fraud, false).reasoning,
    ).not.toContain("could not be read");
  });

  it("takes the name and email from the Stripe customer when the charge carries none", async () => {
    const context = await fetchDisputeContextWith(fakeStripe({ noBillingDetails: true }), {
      stripeDisputeId: "dp_1",
      chargeId: "ch_disputed",
      customerId: null,
    });
    expect(context.customerName).toBe("Morgan Patel");
    expect(context.customerEmail).toBe("morgan@example.com");
  });
});

describe("the AVS half of the fraud triage", () => {
  const fraud = (avsResult: string) =>
    calculateTriage(
      { ...emptyDisputeContext("cus_1"), priorChargesCount: 3, avsResult, cvvResult: "pass" },
      { amountCents: 5000, currency: "usd", reason: "fraudulent" },
      false,
    ).confidence;

  it("claims AVS and CVV both passed only when no address check failed", () => {
    expect(fraud("line1:pass zip:pass")).toBe(85);
    expect(fraud("line1:n/a zip:pass")).toBe(85);
    expect(fraud("line1:fail zip:pass")).toBe(65);
    expect(fraud("line1:pass zip:fail")).toBe(65);
  });
});

describe("the small-dispute rule", () => {
  it.each(["fraudulent", "subscription_canceled", "product_not_received", "general"])(
    "comes before every other rule: %s under the limit is one to accept",
    (reason) => {
      const known = {
        ...emptyDisputeContext("cus_1"),
        priorChargesCount: 9,
        avsResult: "line1:pass zip:pass",
        cvvResult: "pass",
      };
      expect(
        calculateTriage(known, { amountCents: 500, currency: "usd", reason }, false).recommendation,
      ).toBe("accept");
    },
  );

  it.each([
    ["usd", 4999, "accept", "Dispute amount under $50.00."],
    ["jpy", 4999, "accept", "Dispute amount under ¥5,000."],
    ["jpy", 5000, "fight", "Default: marginal case."],
  ])("%s %i: %s", (currency, amountCents, recommendation, start) => {
    const triage = calculateTriage(
      emptyDisputeContext(),
      { amountCents, currency, reason: "general" },
      false,
    );
    expect(triage.recommendation).toBe(recommendation);
    expect(triage.reasoning.startsWith(start)).toBe(true);
  });
});

describe("humanCardCheck", () => {
  it("words the stored AVS pair and a bare check, the CVV, not as machine text", () => {
    expect(humanCardCheck("line1:pass zip:fail")).toBe("Address Pass, ZIP Fail");
    expect(humanCardCheck("line1:n/a zip:pass")).toBe("Address Not checked, ZIP Pass");
    expect(humanCardCheck("pass")).toBe("Pass");
    expect(humanCardCheck(null)).toBe("Unavailable");
  });
});
