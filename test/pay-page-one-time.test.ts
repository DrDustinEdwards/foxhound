import type Stripe from "stripe";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { payViewFor } from "~/lib/card-update/payment-intent-state";
import { withSecurityHeaders } from "~/lib/http/content-security-policy";
import { KIND_CHECKOUT, KIND_PAYMENT } from "~/lib/recovery/payment-kind";
import { isStripeJsScriptUrl, STRIPE_JS_URL } from "~/lib/stripe/stripe-js";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import CardUpdate, { loader as pageLoader, meta } from "~/routes/utility/card-update";

// /p/:token for a failed one-time payment: what the PaymentIntent's status makes the page show, where the loader
// gets the publishable key, that the client secret and the retrieved states reach only this page, and the page's
// Content-Security-Policy.

const world = vi.hoisted(() => ({
  db: null as unknown,
  intent: {} as Record<string, unknown>,
  retrieveError: null as unknown,
  stripeCalls: [] as string[],
  refreshed: [] as unknown[],
  refreshWrites: null as null | (() => void),
  sessions: [] as Record<string, unknown>[],
  target: null as unknown,
}));
vi.mock("~/lib/card-update/token", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/card-update/token")>()),
  verifyCardUpdateToken: async () => ({ accountId: "acc_1" }),
}));
vi.mock("~/lib/card-update/target.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/card-update/target.server")>()),
  resolveTarget: async () => world.target,
}));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => world.db,
}));
vi.mock("~/lib/stripe/connection-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/stripe/connection-client")>()),
  reachConnection: async (_env: unknown, c: { stripeAccessToken: string }) => {
    world.stripeCalls.push(c.stripeAccessToken);
    return {
      paymentIntents: {
        retrieve: async () => {
          if (world.retrieveError) throw world.retrieveError;
          return world.intent;
        },
      },
      checkout: { sessions: { list: async () => ({ data: world.sessions }) } },
    } as unknown as Stripe;
  },
}));
vi.mock("~/lib/stripe-app/tokens.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/stripe-app/tokens.server")>()),
  refreshPublishableKey: async (_env: unknown, c: unknown) => {
    world.refreshed.push(c);
    world.refreshWrites?.();
    return null;
  },
}));

const { oneTimeLoader } = await import("~/lib/card-update/one-time.server");
const schema = await import("~/db/schema");

const env = {} as Env;
const at = new Date("2026-12-01T00:00:00.000Z");

async function seed(over: { publishableKey?: string | null; kind?: "app" | "oauth" } = {}) {
  const mem = createInMemoryDb();
  world.db = mem.db;
  await mem.db.insert(schema.accounts).values({ id: "acc_1", name: "Teamflow", createdAt: at });
  await mem.db.insert(schema.stripeConnections).values({
    id: "conn_1",
    accountId: "acc_1",
    stripeUserId: "acct_m",
    kind: over.kind ?? "app",
    stripeAccessToken: "sealed_1",
    stripePublishableKey: over.publishableKey === undefined ? "pk_live_m" : over.publishableKey,
    livemode: true,
    createdAt: at,
  });
  return mem;
}

const connection = {
  id: "conn_1",
  kind: "app",
  stripeUserId: "acct_m",
  stripeAccessToken: "sealed_1",
  livemode: true,
} as const;
const target = (kind: string, over: Record<string, unknown> = {}) => ({
  accountId: "acc_1",
  linkRef: "fp_1",
  failedPaymentId: "fp_1",
  stripeCustomerId: "",
  subscriptionId: null,
  invoiceId: "pi_1",
  connection,
  resolved: false,
  amountCents: 4200,
  currency: "usd",
  kind,
  customerEmail: "",
  ...over,
});
const get = (query = "") => new Request(`https://foxhoundapp.com/p/tok${query}`);

beforeEach(() => {
  world.intent = {
    status: "requires_payment_method",
    client_secret: "pi_1_secret_x",
    amount: 4200,
    currency: "usd",
  };
  world.retrieveError = null;
  world.stripeCalls = [];
  world.refreshed = [];
  world.refreshWrites = null;
  world.sessions = [];
  vi.restoreAllMocks();
});

describe("what a PaymentIntent's status makes the page show", () => {
  it.each([
    ["requires_payment_method", false, "pay", false],
    ["requires_confirmation", false, "pay", false],
    ["requires_action", false, "pay", false],
    // Back from Stripe.js and still payable: the attempt was declined.
    ["requires_payment_method", true, "pay", true],
    ["succeeded", true, "paid", false],
    ["succeeded", false, "resolved", false],
    ["processing", true, "processing", false],
    ["processing", false, "processing", false],
    ["requires_capture", true, "processing", false],
    ["canceled", false, "canceled", false],
    ["canceled", true, "canceled", false],
  ] as const)("%s (returned: %s) shows %s", (status, returned, view, declined) => {
    expect(payViewFor(status, returned)).toEqual({ view, declined });
  });
});

describe("the loader for a one-time payment kind: payment", () => {
  it("gives the page the client secret and the connected account's publishable key", async () => {
    await seed();
    expect(await oneTimeLoader(env, get(), target(KIND_PAYMENT) as never)).toEqual({
      state: "pay",
      amountCents: 4200,
      currency: "usd",
      merchantName: "Teamflow",
      publishableKey: "pk_live_m",
      clientSecret: "pi_1_secret_x",
      declined: false,
    });
  });

  it("drops the client secret Stripe.js returns with, whether the payment is still open or already recovered", async () => {
    const back =
      "?payment_intent=pi_1&payment_intent_client_secret=pi_1_secret_x&redirect_status=succeeded";
    for (const resolved of [false, true]) {
      world.target = target(KIND_PAYMENT, { resolved });
      const answer = await pageLoader({
        request: get(back),
        params: { token: "tok" },
        context: { get: (key: unknown) => (key === cloudflareContext ? { env, ctx: {} } : null) },
      } as never).catch((e: Response) => e);
      expect(answer).toBeInstanceOf(Response);
      expect((answer as Response).headers.get("Location")).toBe("/p/tok?returned=1");
    }
  });

  const load = (query: string) =>
    pageLoader({
      request: get(query),
      params: { token: "tok" },
      context: { get: (key: unknown) => (key === cloudflareContext ? { env, ctx: {} } : null) },
    } as never) as Promise<{ data: unknown }>;

  it("thanks a customer who comes back after the webhook recorded the payment", async () => {
    for (const kind of [KIND_PAYMENT, KIND_CHECKOUT]) {
      world.target = target(kind, { resolved: true, recovered: true });
      expect((await load("?returned=1")).data).toEqual({ state: "paid" });
      // A later visit to the same link is not a return from paying.
      expect((await load("")).data).toEqual({ state: "resolved" });
    }
    expect(world.stripeCalls).toEqual([]);
  });

  it("still says resolved on the way back when the row ended without a payment, or is not a one-time payment", async () => {
    world.target = target(KIND_PAYMENT, { resolved: true, recovered: false });
    expect((await load("?returned=1")).data).toEqual({ state: "resolved" });
    world.target = target("invoice", { resolved: true, recovered: true });
    expect((await load("?returned=1")).data).toEqual({ state: "resolved" });
  });

  it("says the payment was declined on the way back, and shows the paid and processing states from the live status", async () => {
    await seed();
    const t = target(KIND_PAYMENT) as never;
    expect(await oneTimeLoader(env, get("?returned=1"), t)).toMatchObject({
      state: "pay",
      declined: true,
    });
    world.intent = { status: "succeeded", client_secret: "pi_1_secret_x" };
    expect(await oneTimeLoader(env, get("?returned=1"), t)).toEqual({ state: "paid" });
    expect(await oneTimeLoader(env, get(), t)).toEqual({ state: "resolved" });
    world.intent = { status: "processing", client_secret: "pi_1_secret_x" };
    expect(await oneTimeLoader(env, get("?returned=1"), t)).toEqual({ state: "processing" });
    world.intent = { status: "canceled", client_secret: "pi_1_secret_x" };
    expect(await oneTimeLoader(env, get(), t)).toEqual({
      state: "canceled",
      merchantName: "Teamflow",
    });
  });

  it("refreshes the install's tokens for a publishable key it lacks, and reaches Stripe with the tokens that left", async () => {
    const mem = await seed({ publishableKey: null });
    world.refreshWrites = () => {
      // The refresh wrote the key and rolled the sealed tokens.
      mem.sqlite
        .prepare(
          "UPDATE stripe_connections SET stripe_publishable_key = 'pk_live_new', stripe_access_token = 'sealed_2'",
        )
        .run();
    };
    const answer = await oneTimeLoader(env, get(), target(KIND_PAYMENT) as never);
    expect(world.refreshed).toEqual([
      { stripeUserId: "acct_m", livemode: true, stripeAccessToken: "sealed_1" },
    ]);
    expect(answer).toMatchObject({ state: "pay", publishableKey: "pk_live_new" });
    expect(world.stripeCalls).toEqual(["sealed_2"]);
  });

  it("says to contact the merchant when no publishable key can be had, or the PaymentIntent has no secret", async () => {
    await seed({ publishableKey: null });
    const none = await oneTimeLoader(env, get(), target(KIND_PAYMENT) as never);
    expect(none).toEqual({ state: "unavailable", merchantName: "Teamflow" });
    expect(world.refreshed).toHaveLength(1);

    // A Connect OAuth connection has no refresh to try.
    await seed({ publishableKey: null, kind: "oauth" });
    world.refreshed = [];
    const oauth = target(KIND_PAYMENT, { connection: { ...connection, kind: "oauth" } });
    expect(await oneTimeLoader(env, get(), oauth as never)).toMatchObject({
      state: "unavailable",
    });
    expect(world.refreshed).toEqual([]);

    await seed();
    world.intent = { status: "requires_payment_method", client_secret: null };
    expect(await oneTimeLoader(env, get(), target(KIND_PAYMENT) as never)).toMatchObject({
      state: "unavailable",
    });
  });
});

describe("the log line for a page that cannot take the payment", () => {
  const reasons = (warn: { mock: { calls: unknown[][] } }) =>
    warn.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>);

  it("names which thing was missing, with the payment's kind", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await seed({ publishableKey: null });
    await oneTimeLoader(env, get(), target(KIND_PAYMENT) as never);
    await seed();
    world.intent = { status: "requires_payment_method", client_secret: null };
    await oneTimeLoader(env, get(), target(KIND_PAYMENT) as never);
    await oneTimeLoader(env, get(), target(KIND_PAYMENT, { invoiceId: "" }) as never);
    world.sessions = [{ status: "expired", url: null, cancel_url: null }];
    await oneTimeLoader(env, get(), target(KIND_CHECKOUT) as never);
    expect(reasons(warn)).toEqual([
      {
        event: "pay_page_unavailable",
        reason: "no_publishable_key",
        kind: "payment",
        stripe: null,
      },
      { event: "pay_page_unavailable", reason: "no_client_secret", kind: "payment", stripe: null },
      { event: "pay_page_unavailable", reason: "no_payment_id", kind: "payment", stripe: null },
      {
        event: "pay_page_unavailable",
        reason: "no_checkout_destination",
        kind: "checkout",
        stripe: null,
      },
    ]);
  });

  it("keeps only Stripe's error type and code when Stripe refuses, never its message", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await seed();
    world.retrieveError = {
      type: "StripePermissionError",
      code: "more_permissions_required",
      message: "The key rk_live_x does not have access to pi_1",
    };
    const answer = await oneTimeLoader(env, get(), target(KIND_PAYMENT) as never);
    expect(answer).toEqual({ state: "unavailable", merchantName: "Teamflow" });
    expect(reasons(warn)).toEqual([
      {
        event: "pay_page_unavailable",
        reason: "stripe_error",
        kind: "payment",
        stripe: "StripePermissionError (more_permissions_required)",
      },
    ]);
  });
});

describe("the amount the page shows", () => {
  it("is what the PaymentIntent charges now, not what it was when the payment first failed", async () => {
    await seed();
    world.intent = { ...world.intent, amount: 5500, currency: "eur" };
    expect(await oneTimeLoader(env, get(), target(KIND_PAYMENT) as never)).toMatchObject({
      state: "pay",
      amountCents: 5500,
      currency: "eur",
    });
  });

  it("is the Checkout session's own total when Stripe gives one, else the amount that failed", async () => {
    await seed();
    const t = target(KIND_CHECKOUT) as never;
    const open = { status: "open", url: "https://checkout.stripe.com/c/pay/cs_1" };
    world.sessions = [{ ...open, amount_total: 4725, currency: "cad" }];
    expect(await oneTimeLoader(env, get(), t)).toMatchObject({
      state: "finish",
      amountCents: 4725,
      currency: "cad",
    });
    world.sessions = [open];
    expect(await oneTimeLoader(env, get(), t)).toMatchObject({
      state: "finish",
      amountCents: 4200,
      currency: "usd",
    });
  });
});

describe("the loader for kind: checkout", () => {
  it("offers the button while a way back exists, resolved once it is paid, and the merchant's name when none is left", async () => {
    await seed();
    const t = target(KIND_CHECKOUT) as never;
    world.sessions = [{ status: "open", url: "https://checkout.stripe.com/c/pay/cs_1" }];
    expect(await oneTimeLoader(env, get(), t)).toEqual({
      state: "finish",
      amountCents: 4200,
      currency: "usd",
      merchantName: "Teamflow",
    });
    // It never needs the publishable key, so nothing is refreshed for it.
    expect(world.refreshed).toEqual([]);

    world.sessions = [{ status: "complete", url: null }];
    expect(await oneTimeLoader(env, get(), t)).toEqual({ state: "resolved" });
    world.sessions = [{ status: "expired", url: null, cancel_url: null }];
    expect(await oneTimeLoader(env, get(), t)).toEqual({
      state: "unavailable",
      merchantName: "Teamflow",
    });
  });

  it("sends the pressed button (?go=1) to where the payment can be finished, and shows the page when it cannot", async () => {
    await seed();
    const t = target(KIND_CHECKOUT) as never;
    world.sessions = [{ status: "open", url: "https://checkout.stripe.com/c/pay/cs_1" }];
    const thrown = await oneTimeLoader(env, get("?go=1"), t).catch((r: Response) => r);
    expect((thrown as Response).status).toBe(302);
    expect((thrown as Response).headers.get("Location")).toBe(
      "https://checkout.stripe.com/c/pay/cs_1",
    );
    world.sessions = [{ status: "expired", url: null, cancel_url: null }];
    expect(await oneTimeLoader(env, get("?go=1"), t)).toEqual({
      state: "unavailable",
      merchantName: "Teamflow",
    });
  });

  it("says so when the pressed button cannot reach Stripe, and opens nothing on a demo account", async () => {
    await seed();
    world.sessions = null as never;
    expect(await oneTimeLoader(env, get("?go=1"), target(KIND_CHECKOUT) as never)).toEqual({
      state: "finish",
      amountCents: 4200,
      currency: "usd",
      merchantName: "Teamflow",
      openFailed: true,
    });
    world.sessions = [{ status: "open", url: "https://checkout.stripe.com/c/pay/cs_1" }];
    world.stripeCalls = [];
    const demo = await oneTimeLoader(
      env,
      get("?go=1"),
      target(KIND_CHECKOUT, { accountId: "demo_x" }) as never,
    );
    expect(demo).toMatchObject({ state: "finish", openFailed: true });
    expect(world.stripeCalls).toEqual([]);
  });
});

type Props = Parameters<typeof CardUpdate>[0];
function render(loaderData: Props["loaderData"]): string {
  const props = { loaderData, params: { token: "tok" }, matches: [] } as unknown as Props;
  const router = createMemoryRouter([{ path: "*", element: createElement(CardUpdate, props) }], {
    initialEntries: ["/p/tok"],
  });
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}
const PAY = {
  state: "pay",
  amountCents: 4200,
  currency: "usd",
  merchantName: "Teamflow",
  publishableKey: "pk_live_m",
  clientSecret: "pi_1_secret_x",
  declined: false,
} as const;

describe("the page for a one-time payment", () => {
  it("asks for the payment with the amount and the merchant, and a form with a labeled place for the card", () => {
    const html = render(PAY);
    expect(html).toContain("Finish your payment");
    expect(html).toContain("Your payment of $42.00 to Teamflow did not go through.");
    expect(html).toContain("Pay $42.00");
    expect(html).toContain('aria-label="Payment details"');
    expect(html).toContain("fh-pay-element");
    // The secret is Stripe.js's alone: it is not in the server-rendered HTML as text or an attribute.
    expect(html).not.toContain("pi_1_secret_x");
    expect(html).not.toContain("—");
  });

  it("says a declined payment did not go through, above the form", () => {
    const html = render({ ...PAY, declined: true });
    expect(html).toContain(
      "Your payment did not go through. Check your details or try another payment method.",
    );
    expect(html).toContain('role="alert"');
    expect(render(PAY)).not.toContain('role="alert"');
  });

  it("offers a checkout's one button, and falls back to 'the merchant' with no name", () => {
    const html = render({
      state: "finish",
      amountCents: 4200,
      currency: "usd",
      merchantName: null,
    });
    expect(html).toContain("Continue to payment");
    expect(html).toContain("Your payment of $42.00 to the merchant did not go through.");
    // A link to this page, not a form: the way back can be any https address, which form-action would refuse.
    expect(html).toContain('href="/p/tok?go=1"');
    expect(html).not.toContain("<form");
    expect(
      render({
        state: "finish",
        amountCents: 4200,
        currency: "usd",
        merchantName: null,
        openFailed: true,
      }),
    ).toContain("Could not open the payment page.");
  });

  it("renders the done, processing, canceled and unavailable states, and the existing resolved one", () => {
    expect(render({ state: "paid" })).toContain("Your payment went through. Thank you.");
    expect(render({ state: "processing" })).toContain("being processed");
    const canceled = render({ state: "canceled", merchantName: "Teamflow" });
    expect(canceled).toContain("Teamflow canceled this payment, so nothing is owed here.");
    const gone = render({ state: "unavailable", merchantName: "Teamflow" });
    expect(gone).toContain("can no longer be finished from this link");
    expect(gone).toContain("contact Teamflow");
    expect(render({ state: "unavailable", merchantName: null })).toContain("contact the merchant");
    expect(render({ state: "resolved" })).toContain("This payment has already been resolved");
  });
});

describe("the tab's title", () => {
  const titleOf = (loaderData: Props["loaderData"] | undefined) =>
    (meta({ loaderData } as never) as { title: string }[])[0].title;
  const FINISH = {
    state: "finish",
    amountCents: 4200,
    currency: "usd",
    merchantName: null,
  } as const;

  it("names what the page asks for or says", () => {
    expect(titleOf(FINISH)).toBe("Finish your payment - Foxhound");
    expect(titleOf(PAY)).toBe("Finish your payment - Foxhound");
    expect(titleOf({ state: "paid" })).toBe("Payment received - Foxhound");
    expect(titleOf({ state: "ready", payInvoice: true })).toBe("Pay your invoice - Foxhound");
    expect(titleOf({ state: "resubscribe", planName: null })).toBe(
      "Reactivate your subscription - Foxhound",
    );
    expect(titleOf({ state: "ready" })).toBe("Update payment method - Foxhound");
    expect(titleOf({ state: "setup_failed" })).toBe("Update payment method - Foxhound");
    // No loader data: the loader threw.
    expect(titleOf(undefined)).toBe("Update payment method - Foxhound");
  });

  it("is the page's own heading in every state that does not ask for a card", () => {
    const states: Props["loaderData"][] = [
      { state: "invalid" },
      { state: "resolved" },
      { state: "done" },
      { state: "handled" },
      { state: "resubscribed" },
      { state: "resubscribe", planName: "Pro" },
      { state: "ready", payInvoice: true },
      FINISH,
      PAY,
      { state: "paid" },
      { state: "processing" },
      { state: "canceled", merchantName: null },
      { state: "unavailable", merchantName: null },
    ];
    for (const loaded of states) {
      const heading = titleOf(loaded).replace(/ - Foxhound$/, "");
      const html = render(loaded).replaceAll("&#x27;", "'");
      expect(html, loaded.state).toContain(`>${heading}</h1>`);
    }
  });
});

describe("Stripe.js's address", () => {
  it("is the release named for the pinned API version, on js.stripe.com, and the Trusted Types rule passes only Stripe.js's origins", () => {
    expect(STRIPE_JS_URL).toBe("https://js.stripe.com/endive/stripe.js");
    expect(isStripeJsScriptUrl(STRIPE_JS_URL)).toBe(true);
    expect(isStripeJsScriptUrl("https://m.js.stripe.com/v1/x.js")).toBe(true);
    for (const bad of [
      "https://js.stripe.com.evil.example/x.js",
      "https://evilstripe.com/x.js",
      "http://js.stripe.com/x.js",
      "not a url",
    ]) {
      expect(isStripeJsScriptUrl(bad)).toBe(false);
    }
  });
});

describe("the Content-Security-Policy of the customer page", () => {
  const html = () => new Response("<html></html>", { headers: { "content-type": "text/html" } });
  const cspOf = (path: string) =>
    withSecurityHeaders(
      html(),
      new Request(`https://foxhoundapp.com${path}`),
      "YWJjZGVmZ2hpamtsbW5vcA==",
    ).headers.get("content-security-policy") ?? "";
  const directive = (csp: string, name: string) =>
    csp
      .split(";")
      .map((d) => d.trim())
      .find((d) => d.startsWith(`${name} `)) ?? "";

  it("lets Stripe.js load, frame and call Stripe on /p/:token, with the page's nonce still on script-src", () => {
    const csp = cspOf("/p/tok");
    expect(directive(cspOf("/p/tok/"), "script-src")).toContain("https://js.stripe.com");
    expect(directive(csp, "script-src")).toContain("https://js.stripe.com");
    expect(directive(csp, "script-src")).toContain("'nonce-YWJjZGVmZ2hpamtsbW5vcA=='");
    expect(directive(csp, "frame-src")).toContain("https://js.stripe.com");
    expect(directive(csp, "frame-src")).toContain("https://hooks.stripe.com");
    expect(directive(csp, "connect-src")).toContain("https://api.stripe.com");
    // What the site always allowed stays.
    expect(directive(csp, "script-src")).toContain("https://challenges.cloudflare.com");
  });

  it("names no Stripe.js origin on any other route", () => {
    for (const path of [
      "/",
      "/pricing",
      "/login",
      "/console",
      "/p",
      "/p/",
      "/p/a/b",
      "/e/c/tok",
      "/api/auth/get-session",
    ]) {
      const csp = cspOf(path);
      expect(csp, path).not.toContain("js.stripe.com");
      expect(csp, path).not.toContain("api.stripe.com");
      expect(csp, path).not.toContain("hooks.stripe.com");
    }
  });
});
