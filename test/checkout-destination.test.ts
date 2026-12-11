import type Stripe from "stripe";
import { describe, expect, it } from "vitest";

import { resolveCheckoutDestination } from "~/lib/card-update/checkout-destination";

// A failed Checkout or Payment Link payment sends the customer back to where it can be paid, in this order: the
// same open session, its unexpired recovery URL, the Payment Link, the merchant's cancel_url, else nothing.

const NOW = 1_800_000_000_000;
const SECONDS = NOW / 1000;

interface World {
  intent?: Record<string, unknown>;
  sessions?: Record<string, unknown>[];
  link?: Record<string, unknown>;
}

function stripeWith(world: World) {
  const calls = { list: [] as unknown[], links: [] as string[] };
  const stripe = {
    paymentIntents: {
      retrieve: async () => ({ status: "requires_payment_method", ...world.intent }),
    },
    checkout: {
      sessions: {
        list: async (params: unknown) => {
          calls.list.push(params);
          return { data: world.sessions ?? [] };
        },
      },
    },
    paymentLinks: {
      retrieve: async (id: string) => {
        calls.links.push(id);
        return world.link;
      },
    },
  } as unknown as Stripe;
  return { stripe, calls };
}

const expired = { status: "expired", url: null };
const resolve = (world: World, email: string | null = null) => {
  const { stripe, calls } = stripeWith(world);
  return resolveCheckoutDestination({
    stripe,
    paymentIntentId: "pi_1",
    customerEmail: email,
    now: NOW,
  }).then((destination) => ({ destination, calls }));
};

describe("where a failed Checkout payment is finished", () => {
  it("1. reopens the same session while it is open", async () => {
    const { destination, calls } = await resolve({
      sessions: [{ status: "open", url: "https://checkout.stripe.com/c/pay/cs_1" }],
    });
    expect(destination).toEqual({
      kind: "redirect",
      url: "https://checkout.stripe.com/c/pay/cs_1",
      via: "session",
    });
    expect(calls.list).toEqual([{ payment_intent: "pi_1", limit: 1 }]);
  });

  it("2. uses the recovery URL of an expired session while it has not expired", async () => {
    const { destination } = await resolve({
      sessions: [
        {
          ...expired,
          payment_link: "plink_1",
          after_expiration: {
            recovery: { url: "https://checkout.stripe.com/r/live_1", expires_at: SECONDS + 60 },
          },
        },
      ],
    });
    expect(destination).toEqual({
      kind: "redirect",
      url: "https://checkout.stripe.com/r/live_1",
      via: "recovery",
    });
  });

  it("3. falls to the Payment Link when the recovery URL is spent, with the customer's email prefilled", async () => {
    const world: World = {
      sessions: [
        {
          ...expired,
          payment_link: "plink_1",
          cancel_url: "https://shop.example/cart",
          after_expiration: {
            recovery: { url: "https://checkout.stripe.com/r/old", expires_at: SECONDS - 1 },
          },
        },
      ],
      link: { active: true, url: "https://buy.stripe.com/test_abc" },
    };
    const { destination, calls } = await resolve(world, "jenny+tips@example.com");
    expect(calls.links).toEqual(["plink_1"]);
    expect(destination).toMatchObject({ kind: "redirect", via: "payment_link" });
    const url = new URL((destination as { url: string }).url);
    expect(url.origin + url.pathname).toBe("https://buy.stripe.com/test_abc");
    expect(url.searchParams.get("prefilled_email")).toBe("jenny+tips@example.com");
  });

  it("3. sends a Payment Link as it is when the email is not known, and never to a deactivated link", async () => {
    const world: World = {
      sessions: [{ ...expired, payment_link: "plink_1", cancel_url: "https://shop.example/cart" }],
      link: { active: true, url: "https://buy.stripe.com/test_abc" },
    };
    expect((await resolve(world, "")).destination).toEqual({
      kind: "redirect",
      url: "https://buy.stripe.com/test_abc",
      via: "payment_link",
    });
    // Stripe answers a deactivated link with an expiry page, so the merchant's own page is the better place.
    const inactive = { ...world, link: { active: false, url: "https://buy.stripe.com/test_abc" } };
    expect((await resolve(inactive)).destination).toEqual({
      kind: "redirect",
      url: "https://shop.example/cart",
      via: "cancel_url",
    });
  });

  it("4. returns the customer to the merchant's cancel_url when nothing else is open", async () => {
    const { destination, calls } = await resolve({
      sessions: [{ ...expired, payment_link: null, cancel_url: "https://shop.example/cart" }],
    });
    expect(destination).toEqual({
      kind: "redirect",
      url: "https://shop.example/cart",
      via: "cancel_url",
    });
    expect(calls.links).toEqual([]);
  });

  it("5. says there is no way back when no destination is left, or none is safe to send a browser to", async () => {
    expect((await resolve({ sessions: [{ ...expired, cancel_url: null }] })).destination).toEqual({
      kind: "unavailable",
    });
    expect((await resolve({ sessions: [] })).destination).toEqual({ kind: "unavailable" });
    for (const cancel_url of ["javascript:alert(1)", "http://shop.example/cart", "not a url"]) {
      expect((await resolve({ sessions: [{ ...expired, cancel_url }] })).destination).toEqual({
        kind: "unavailable",
      });
    }
  });

  it("is paid when the PaymentIntent has succeeded or the session is complete, and sends nobody anywhere", async () => {
    const open = { status: "open", url: "https://checkout.stripe.com/c/pay/cs_1" };
    expect(
      (await resolve({ intent: { status: "succeeded" }, sessions: [open] })).destination,
    ).toEqual({
      kind: "paid",
    });
    expect(
      (
        await resolve({
          sessions: [{ status: "complete", url: null, cancel_url: "https://a.example" }],
        })
      ).destination,
    ).toEqual({ kind: "paid" });
  });
});
