import { describe, expect, it } from "vitest";

import {
  NOW_S,
  failed,
  paidLater,
  payments,
  piEvent,
  pis,
  processConnectedWebhook,
  recoveries,
  seed,
  steps,
} from "./helpers/one-time";

// A WooCommerce shopper whose card failed and who then pays: the same order, or a new one with another total.

describe("a later payment on the store", () => {
  const order = (id: string, more = {}) => ({
    site_url: "https://shop.example.com",
    order_id: id,
    ...more,
  });
  const paidOrder = (metadata: Record<string, string>, email = "buyer@example.com") => {
    pis.pi_2 = { status: "succeeded", amount: 1800, billingEmail: email, metadata };
    return paidLater("pi_2", {
      amount: 1800,
      amount_received: 1800,
      created: NOW_S + 500,
      metadata,
    });
  };

  // A guest on another device: a new Stripe customer, and no email on the payment itself.
  it("for a new order on the same store with another total: the emails stop, and nothing is recovered", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", metadata: order("1001") };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    expect(await paidOrder(order("1002"))).toEqual({ status: "applied" });
    expect((await payments(db))[0]).toMatchObject({ status: "cancelled" });
    expect(await recoveries(db)).toEqual([]);
    expect((await steps(db)).every((step) => step.result !== null)).toBe(true);
  });

  it("for a new order on the same store with the same total: the emails stop, and nothing is recovered", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", amount: 1800, metadata: order("1001") };
    await failed("pi_1", { amount: 1800, receipt_email: "buyer@example.com" });
    expect(await paidOrder(order("1002"))).toEqual({ status: "applied" });
    expect((await payments(db))[0]).toMatchObject({ status: "cancelled" });
    expect(await recoveries(db)).toEqual([]);
  });

  it("for the same order at another total, as a guest: recovered", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", metadata: order("1001") };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    expect(await paidOrder(order("1001"))).toEqual({ status: "applied" });
    expect((await payments(db))[0]).toMatchObject({
      status: "recovered",
      processorPaymentId: "pi_2",
    });
  });

  it.each([
    ["another store", order("1001"), order("1002", { site_url: "https://other.example.com" })],
    ["another person", order("1001"), order("1002"), "someone.else@example.com"],
    ["a renewal the store charged", order("1001"), order("1002", { payment_type: "recurring" })],
    ["a one-off beside an owed renewal", order("1", { payment_type: "recurring" }), order("2")],
  ])("an order for %s leaves the emails running", async (_what, owed, paid, email?: string) => {
    const db = await seed();
    const page = { foxhound_pay_url: "https://shop.example.com/pay" };
    pis.pi_1 = { status: "requires_payment_method", metadata: { ...owed, ...page } };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    expect(await paidOrder(paid, email)).toEqual({
      status: "ignored",
      reason: "no_failed_payment",
    });
    expect((await payments(db))[0].status).toBe("active");
  });

  it("while the emails are still going out, days later: they stop", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", metadata: order("1001") };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    pis.pi_2 = { status: "succeeded", metadata: order("1002") };
    const at = NOW_S + 5 * 86_400;
    const paid = {
      amount: 1000,
      amount_received: 1000,
      receipt_email: "buyer@example.com",
      created: at,
      metadata: order("1002"),
    };
    const event = piEvent("succeeded", "pi_2", paid, at);
    await processConnectedWebhook({} as Env, event, new Date(at * 1000));
    expect((await payments(db))[0].status).toBe("cancelled");
  });

  it("for under half as much is another purchase: the emails go on", async () => {
    const db = await seed();
    pis.pi_1 = { status: "requires_payment_method", metadata: order("1001") };
    await failed("pi_1", { receipt_email: "buyer@example.com" });
    pis.pi_2 = { status: "succeeded", billingEmail: "buyer@example.com" };
    const paid = {
      amount: 999,
      amount_received: 999,
      created: NOW_S + 500,
      metadata: order("1002"),
    };
    expect(await paidLater("pi_2", paid)).toEqual({
      status: "ignored",
      reason: "no_failed_payment",
    });
    expect((await payments(db))[0].status).toBe("active");
  });
});
