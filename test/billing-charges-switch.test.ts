import { describe, expect, it, vi } from "vitest";

import { runChargeRetrySweep } from "~/lib/billing/charge-retry";
import { createPlatformInvoice, payPlatformInvoice } from "~/lib/billing/stripe-invoice";

// Turning the switch (app/lib/billing/charges-switch.ts) off stops every charge, whatever D1 says.
vi.mock("~/lib/billing/charges-switch", () => ({
  PLATFORM_CHARGES_ENABLED: false,
  PLATFORM_TAX_ENABLED: false,
}));

describe("the platform charges switch", () => {
  it("while off lets nothing reach Stripe", async () => {
    const env = {} as Env; // any D1 or Stripe access would throw on this
    await expect(runChargeRetrySweep(env, Date.now())).resolves.toEqual([]);
    await expect(
      createPlatformInvoice(env, {
        platformCustomerId: "cus_platform",
        currency: "usd",
        lines: [],
        billingInvoiceId: "inv_1",
        periodStart: new Date(),
        billingEmail: async () => null,
      } as never),
    ).rejects.toThrow(/switched off/);
    await expect(payPlatformInvoice(env, "in_1", 1)).rejects.toThrow(/switched off/);
  });
});
