import { beforeEach, describe, expect, it, vi } from "vitest";

// Charges and tax are both on here; the default (tax off) call shape is covered in billing-stripe-invoice.test.ts.
vi.mock("~/lib/billing/charges-switch", () => ({
  PLATFORM_CHARGES_ENABLED: true,
  PLATFORM_TAX_ENABLED: true,
}));

const stripe = vi.hoisted(() => ({
  customer: { value: {} as Record<string, unknown> },
  invoices: {
    create: vi.fn(async (_params: unknown) => ({ id: "in_1" })),
    finalizeInvoice: vi.fn(async () => ({ id: "in_1", hosted_invoice_url: null })),
  },
  invoiceItems: { create: vi.fn(async (_params: unknown) => ({ id: "ii_1" })) },
  customers: { retrieve: vi.fn(async () => stripe.customer.value) },
}));
vi.mock("~/lib/stripe/client", () => ({ getStripe: () => stripe }));

const { createPlatformInvoice, hasTaxLocation, PLATFORM_TAX_CODE } =
  await import("~/lib/billing/stripe-invoice");

const input = {
  platformCustomerId: "cus_1",
  currency: "usd",
  billingInvoiceId: "inv_1",
  periodStart: new Date(Date.UTC(2026, 5, 1)),
  lines: [{ type: "recovery_fee", amountCents: 2_000, description: "Fee", idempotencyKey: "k1" }],
};
const card = { id: "cus_1", invoice_settings: { default_payment_method: "pm_1" } };

beforeEach(() => vi.clearAllMocks());

describe("platform invoice tax", () => {
  it("turns on automatic tax and tags each item exclusive with the SaaS code", async () => {
    stripe.customer.value = { ...card, tax: { automatic_tax: "supported" } };
    await createPlatformInvoice({} as Env, input);
    expect(stripe.invoices.create.mock.calls[0]![0]).toMatchObject({
      automatic_tax: { enabled: true },
    });
    expect(stripe.invoiceItems.create.mock.calls[0]![0]).toMatchObject({
      tax_behavior: "exclusive",
      tax_code: PLATFORM_TAX_CODE,
    });
  });

  it("stops before creating anything when Stripe cannot place the customer", async () => {
    stripe.customer.value = { ...card };
    await expect(createPlatformInvoice({} as Env, input)).rejects.toThrow(/billing address/);
    expect(stripe.invoices.create).not.toHaveBeenCalled();
  });

  it("accepts supported and not_collecting, refuses the rest", () => {
    expect(hasTaxLocation({ tax: { automatic_tax: "supported" } })).toBe(true);
    expect(hasTaxLocation({ tax: { automatic_tax: "not_collecting" } })).toBe(true);
    expect(hasTaxLocation({ tax: { automatic_tax: "unrecognized_location" } })).toBe(false);
    expect(hasTaxLocation({})).toBe(false);
  });
});
