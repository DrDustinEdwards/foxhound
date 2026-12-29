import { describe, expect, it } from "vitest";

import {
  assertSessionBelongsToAccount,
  finalizeBillingSetupSession,
} from "~/lib/billing/platform-customer";

// The return-leg session_id is an unauthenticated URL param: finalize must verify the session belongs to the calling account before any customers.update.

describe("billing-setup finalize rejects a session it does not own", () => {
  it("assertSessionBelongsToAccount rejects a foreign customer and a null expected id", () => {
    expect(assertSessionBelongsToAccount({ customer: "cus_B" }, "cus_A").ok).toBe(false);
    expect(assertSessionBelongsToAccount({ customer: "cus_B" }, null).ok).toBe(false);
    expect(assertSessionBelongsToAccount({ customer: null }, "cus_A").ok).toBe(false);
    const owned = assertSessionBelongsToAccount({ customer: "cus_A" }, "cus_A");
    expect(owned).toEqual({ ok: true, customerId: "cus_A" });
    expect(assertSessionBelongsToAccount({ customer: { id: "cus_A" } }, "cus_A").ok).toBe(true);
  });

  it("finalize NEVER calls stripe.customers.update when the session belongs to another account", async () => {
    let updateCalls = 0;
    const result = await finalizeBillingSetupSession(
      {} as Env,
      { sessionId: "cs_B", expectedCustomerId: "cus_A" },
      {
        // Merchant B's completed session.
        retrieveSession: async () =>
          ({
            status: "complete",
            customer: "cus_B",
            setup_intent: { payment_method: "pm_B" },
          }) as never,
        setDefaultPaymentMethod: async () => {
          updateCalls += 1;
        },
      },
    );

    expect(result.ok).toBe(false);
    expect(updateCalls).toBe(0);
  });

  it("finalize DOES set the default payment method for a session the account owns", async () => {
    const calls: { customerId: string; paymentMethodId: string }[] = [];
    const result = await finalizeBillingSetupSession(
      {} as Env,
      { sessionId: "cs_A", expectedCustomerId: "cus_A" },
      {
        retrieveSession: async () =>
          ({
            status: "complete",
            customer: "cus_A",
            setup_intent: { payment_method: "pm_A" },
          }) as never,
        setDefaultPaymentMethod: async (customerId, paymentMethodId) => {
          calls.push({ customerId, paymentMethodId });
        },
      },
    );

    expect(result.ok).toBe(true);
    expect(calls).toEqual([{ customerId: "cus_A", paymentMethodId: "pm_A" }]);
  });

  it("an older session's return URL, or one already applied, does not replace the newer card", async () => {
    const applied: string[] = [];
    const finalize = (created: number, paymentMethod: string, appliedCreated: string | undefined) =>
      finalizeBillingSetupSession(
        {} as Env,
        { sessionId: "cs_A", expectedCustomerId: "cus_A" },
        {
          retrieveSession: async () =>
            ({
              status: "complete",
              created,
              customer: { id: "cus_A", metadata: { setup_session_created: appliedCreated } },
              setup_intent: { payment_method: paymentMethod },
            }) as never,
          setDefaultPaymentMethod: async (_customerId, paymentMethodId, sessionCreated) => {
            applied.push(`${paymentMethodId}@${sessionCreated}`);
          },
        },
      );

    // A customer with no session applied yet, then a newer session: both set the card and stamp their time.
    expect((await finalize(100, "pm_first", undefined)).ok).toBe(true);
    expect((await finalize(200, "pm_newer", "100")).ok).toBe(true);
    // The first session's URL opened again, and the newer one's webhook after its return: neither writes.
    expect((await finalize(100, "pm_first", "200")).ok).toBe(true);
    expect((await finalize(200, "pm_newer", "200")).ok).toBe(true);
    expect(applied).toEqual(["pm_first@100", "pm_newer@200"]);
  });
});
