import { describe, expect, it } from "vitest";

import { winbackRefusal } from "~/lib/recovery/winback-offer";

import { canceledSubscription, livePrice } from "./helpers/canceled-subscription";

// Which endings may be offered again: the customer's own choice, of something the merchant still sells.

const base = canceledSubscription();
const atOnce = { cancel_at: null, cancel_at_period_end: false };
const said = { reason: "cancellation_requested", feedback: "too_expensive", comment: null };
const item = (price: object) => ({ items: { data: [{ quantity: 1, price: livePrice(price) }] } });

describe("winbackRefusal", () => {
  it.each([
    ["left to run to the end of its period", {}, null],
    [
      "the same from the portal on flexible billing, which sets only cancel_at",
      { cancel_at_period_end: false, billing_mode: { type: "flexible" } },
      null,
    ],
    ["ended at once, with the customer's reason", { ...atOnce, cancellation_details: said }, null],
    ["ended at once with no reason", atOnce, "ended_by_merchant"],
    ["ended before the date it was to end", { ended_at: base.canceled_at }, "ended_by_merchant"],
    ["set to end when it was made", { canceled_at: base.created }, "fixed_term"],
    ["ended by its schedule", { schedule: "sub_sched_1" }, "fixed_term"],
    ["ended on a date the merchant set", { cancel_at_period_end: false }, "fixed_term"],
    ["failed payment", { cancellation_details: { reason: "payment_failed" } }, "not_the_customer"],
    ["dispute", { cancellation_details: { reason: "payment_disputed" } }, "not_the_customer"],
    ["no reason recorded", { cancellation_details: null }, "not_the_customer"],
    ["archived price, or one made for one purchase", item({ active: false }), "not_for_sale"],
    ["archived product", item({ product: { active: false } }), "not_for_sale"],
    ["deleted product", item({ product: { deleted: true } }), "not_for_sale"],
    ["an event's product, which is only an id", item({ product: "prod_1" }), null],
    ["opted out on the subscription", { metadata: { foxhound_win_back: "off" } }, "opted_out"],
    [
      "opted out on the product",
      item({ product: { active: true, metadata: { foxhound_win_back: "Off" } } }),
      "opted_out",
    ],
  ])("%s", (_label, overrides, expected) => {
    expect(winbackRefusal(canceledSubscription(overrides))).toBe(expected);
  });
});
