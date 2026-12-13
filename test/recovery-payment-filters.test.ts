import { withParams } from "capsomer/behavior/filter-bar";
import { describe, expect, it } from "vitest";

import { buildPaymentParams, type PaymentFilterState } from "~/lib/recovery/payment-filters";

const BOUNDS = {
  minCents: 0,
  maxCents: 100_000,
  currency: "usd",
  defaultCurrency: "usd",
  currencies: ["usd"],
};

function filters(overrides: Partial<PaymentFilterState> = {}): PaymentFilterState {
  return {
    search: "",
    status: "",
    declineCategory: "",
    time: "all",
    sort: "newest",
    pageSize: 50,
    amountMinCents: BOUNDS.minCents,
    amountMaxCents: BOUNDS.maxCents,
    ...overrides,
  };
}

const build = (f: PaymentFilterState, overrides?: Record<string, string>) =>
  buildPaymentParams(f, { bounds: BOUNDS, defaultPageSize: 50, overrides });

describe("buildPaymentParams carries the amount range", () => {
  it("keeps the range across a status-pill override", () => {
    const params = build(filters({ amountMinCents: 5_000, amountMaxCents: 40_000 }), {
      status: "active",
    });
    expect(params.status).toBe("active");
    expect(params.amountMin).toBe("5000");
    expect(params.amountMax).toBe("40000");
  });

  it("omits a bound that does not narrow anything", () => {
    const params = build(filters());
    expect(params.amountMin).toBeNull();
    expect(params.amountMax).toBeNull();
    expect(withParams("/payments", params)).toBe("/payments");
  });

  it("still round-trips the other dimensions", () => {
    const params = build(
      filters({
        search: "acme",
        declineCategory: "soft",
        time: "30d",
        sort: "amount_desc",
        pageSize: 25,
      }),
    );
    expect(withParams("/payments", params)).toBe(
      "/payments?q=acme&category=soft&time=30d&sort=amount_desc&perPage=25",
    );
  });

  it("clears a param when an override is empty", () => {
    const params = build(filters({ status: "active" }), { status: "" });
    expect(withParams("/payments", params)).toBe("/payments");
  });
});
