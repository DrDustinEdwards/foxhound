import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import { canceledSubscription, livePrice } from "./helpers/canceled-subscription";
import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection } from "./helpers/seed";

// /p/:token resubscribe mode: a click creates exactly one Checkout Session on the connected account with
// the win-back metadata, and records no outcome (the completion does). The real service runs against a
// stubbed SDK, so the exact arguments to Stripe are read.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  connectedTokens: [] as string[],
  platformClientCalls: 0,
  sessionsCreated: [] as Record<string, unknown>[],
  sessionKeys: [] as unknown[],
  subscriptionsRetrieved: [] as string[],
  subscription: null as unknown,
  current: [] as unknown[],
  lastCharge: { id: "ch_last", refunded: false, disputed: false },
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/stripe/encryption", () => ({
  decryptToken: async (_env: unknown, cipher: string) => `plain:${cipher}`,
}));

vi.mock("~/lib/stripe/client", () => {
  const stripe = {
    checkout: {
      sessions: {
        create: async (params: Record<string, unknown>, options?: { idempotencyKey?: string }) => {
          harness.sessionKeys.push(options?.idempotencyKey);
          harness.sessionsCreated.push(params);
          return { url: "https://checkout.stripe.test/c/pay/cs_1" };
        },
      },
    },
    subscriptions: {
      retrieve: async (id: string) => {
        harness.subscriptionsRetrieved.push(id);
        if (!harness.subscription) throw new Error("no such subscription");
        return harness.subscription;
      },
      // As Stripe does: a status filters, and none lists all that are not canceled.
      list: async function* ({ status }: { status?: string }) {
        for (const s of harness.current as { status: string }[]) {
          if (!status || s.status === status) yield s;
        }
      },
    },
    invoicePayments: {
      list: async function* () {
        yield { created: 1, payment: { payment_intent: "pi_last" } };
      },
    },
    paymentIntents: { retrieve: async () => ({ latest_charge: harness.lastCharge }) },
  };
  return {
    getConnectedStripe: (accessToken: string) => {
      harness.connectedTokens.push(accessToken);
      return stripe;
    },
    getStripe: () => {
      harness.platformClientCalls += 1;
      return stripe;
    },
  };
});

const { loader, action } = await import("~/routes/utility/card-update");
const { signCardUpdateToken, verifyCardUpdateToken } = await import("~/lib/card-update/token");
const { CARD_UPDATE_TOKEN_MAX_AGE_MS } = await import("~/lib/constants");

const ACCOUNT = "acct_1";
const ENV = { ENCRYPTION_KEY: "ab".repeat(32) } as unknown as Env;

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];

const ctx = {
  get(key: unknown) {
    if (key === cloudflareContext) return { env: ENV, ctx: {} as ExecutionContext };
    throw new Error("unexpected context key");
  },
} as unknown as Parameters<typeof loader>[0]["context"];

beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  harness.connectedTokens = [];
  harness.platformClientCalls = 0;
  harness.sessionsCreated = [];
  harness.sessionKeys = [];
  harness.subscriptionsRetrieved = [];
  harness.subscription = canceledSubscription({
    latest_invoice: "in_last",
    metadata: { order_id: "order_7" },
    description: "The Tuesday club",
    items: { data: [{ price: livePrice(), quantity: 3 }] },
  });
  harness.current = [];
  harness.lastCharge = { id: "ch_last", refunded: false, disputed: false };
  seedAccount(ACCOUNT);
});

function held(status: string, priceId: string) {
  return { id: "sub_new", status, items: { data: [{ price: { id: priceId } }] } };
}

function seedAccount(accountId: string, connectionId = "c1"): void {
  addAccount(sqlite, { id: accountId });
  addConnection(sqlite, { id: connectionId, accountId });
}

function seedSequence(
  opts: {
    id?: string;
    status?: string;
    accountId?: string;
    connectionId?: string | null;
    planName?: string | null;
  } = {},
): string {
  const id = opts.id ?? "wb_1";
  sqlite
    .prepare(
      "INSERT INTO win_back_sequences (id, account_id, stripe_customer_id, stripe_subscription_id, customer_email, customer_name, plan_name, amount_cents, currency, status, created_at, stripe_connection_id) VALUES (?, ?, 'cus_wb', 'sub_dead', 'buyer@acme.test', 'Jane', ?, 4900, 'usd', ?, 1000, ?)",
    )
    .run(
      id,
      opts.accountId ?? ACCOUNT,
      opts.planName === undefined ? "Pro" : opts.planName,
      opts.status ?? "active",
      opts.connectionId === undefined ? "c1" : opts.connectionId,
    );
  return id;
}

async function resubscribeToken(
  opts: { sequenceId?: string; accountId?: string; stepNumber?: number } = {},
): Promise<string> {
  return signCardUpdateToken(ENV, {
    winBackSequenceId: opts.sequenceId ?? "wb_1",
    winBackStepNumber: opts.stepNumber ?? 2,
    accountId: opts.accountId ?? ACCOUNT,
  });
}

async function load(token: string, search = ""): Promise<Record<string, unknown>> {
  const res = (await loader({
    context: ctx,
    request: new Request(`https://foxhoundapp.test/p/${token}${search}`),
    params: { token },
  } as never)) as unknown as { data: Record<string, unknown> };
  return res.data;
}

async function post(token: string): Promise<Response> {
  return (await action({
    context: ctx,
    request: new Request(`https://foxhoundapp.test/p/${token}`, { method: "POST" }),
    params: { token },
  } as never)) as unknown as Response;
}

function outcomeRows() {
  return sqlite.prepare("SELECT id, event_type AS eventType FROM outcomes").all();
}

describe("the resubscribe token", () => {
  it("an expired token refuses", async () => {
    const issued = Date.now() - CARD_UPDATE_TOKEN_MAX_AGE_MS - 1000;
    const spy = vi.spyOn(Date, "now").mockReturnValue(issued);
    const token = await resubscribeToken();
    spy.mockRestore();

    expect(await verifyCardUpdateToken(ENV, token)).toBeNull();
    expect(await load(token)).toEqual({ state: "invalid" });
  });

  it.each([
    ["a sequence id with no step number", { winBackSequenceId: "wb_1", accountId: ACCOUNT }],
    [
      "a token carrying two targets",
      {
        winBackSequenceId: "wb_1",
        winBackStepNumber: 1,
        failedPaymentId: "fp_1",
        accountId: ACCOUNT,
      },
    ],
  ])("%s refuses", async (_label, claims) => {
    const token = await signCardUpdateToken(ENV, claims);
    expect(await verifyCardUpdateToken(ENV, token)).toBeNull();
  });
});

describe("the page", () => {
  it("another account's token stays invalid even when the other layers are satisfied", async () => {
    // Another account's live connection, with the sequence pointed at it, leaves only the sequence
    // query's own account filter to refuse.
    seedAccount("acct_other", "c_other");
    seedSequence({ connectionId: "c_other" });
    const token = await resubscribeToken({ accountId: "acct_other" });

    expect(await load(token)).toEqual({ state: "invalid" });
    expect(JSON.stringify(await post(token))).toContain("no longer active");
    expect(harness.sessionsCreated).toEqual([]);
  });

  it("a sequence whose connection is gone is invalid, never a dead button", async () => {
    seedSequence({ connectionId: null });
    sqlite.prepare("UPDATE stripe_connections SET disconnected_at = 2000 WHERE id = 'c1'").run();
    expect(await load(await resubscribeToken())).toEqual({ state: "invalid" });
  });
});

describe("the click creates exactly one Checkout Session", () => {
  it("on the connected account, with the stored price, the customer and the metadata", async () => {
    seedSequence();
    const token = await resubscribeToken({ stepNumber: 3 });

    const res = await post(token);

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://checkout.stripe.test/c/pay/cs_1");

    expect(harness.sessionsCreated).toHaveLength(1);
    const params = harness.sessionsCreated[0];
    expect(params.mode).toBe("subscription");
    expect(params.customer).toBe("cus_wb");
    expect(harness.subscriptionsRetrieved).toEqual(["sub_dead"]);
    expect(params.line_items).toEqual([{ price: "price_pro", quantity: 3 }]);
    expect(params.metadata).toEqual({ win_back_sequence_id: "wb_1", win_back_step_number: "3" });
    // The merchant's own metadata and description come along, so its system knows what this is for.
    expect(params.subscription_data).toEqual({
      metadata: { order_id: "order_7", win_back_sequence_id: "wb_1", win_back_step_number: "3" },
      description: "The Tuesday club",
    });
    expect(params.success_url).toBe(`https://foxhoundapp.test/p/${token}?done=1`);
    expect(params.cancel_url).toBe(`https://foxhoundapp.test/p/${token}`);

    // Every client in the flow uses the merchant's token, never the platform key.
    expect(harness.connectedTokens).toEqual(["plain:enc"]);
    expect(harness.platformClientCalls).toBe(0);

    // A click is not a reactivation.
    expect(outcomeRows()).toEqual([]);
    expect(
      sqlite.prepare("SELECT status, reactivated_at AS at FROM win_back_sequences").all(),
    ).toEqual([{ status: "active", at: null }]);
  });

  it("a double click asks Stripe for the same session, and a click after it expired for a new one", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-10T12:01:00Z") });
    try {
      seedSequence();
      const token = await resubscribeToken();
      for (const at of ["12:01:00", "12:01:02", "13:20:00"]) {
        vi.setSystemTime(new Date(`2026-11-10T${at}Z`));
        await post(token);
        const opensFor = (harness.sessionsCreated.at(-1)!.expires_at as number) * 1000 - Date.now();
        expect(opensFor).toBeGreaterThanOrEqual(60 * 60 * 1000);
      }
      const [first, second, later] = harness.sessionKeys;
      expect(first).toMatch(/^winback-checkout:[0-9a-f]{64}$/);
      expect(second).toBe(first);
      expect(harness.sessionsCreated[1]).toEqual(harness.sessionsCreated[0]);
      expect(later).not.toBe(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a subscription whose price cannot be read refuses, and creates no session", async () => {
    seedSequence();
    harness.subscription = canceledSubscription({ items: { data: [] } });

    const res = (await post(await resubscribeToken())) as unknown as {
      data: { error: string };
      init?: { status: number };
    };

    expect(harness.sessionsCreated).toEqual([]);
    expect(JSON.stringify(res)).toContain("no longer available");
  });

  it("a subscription Stripe cannot return is a clean refusal, never a stack trace", async () => {
    seedSequence();
    harness.subscription = null;

    const res = await post(await resubscribeToken());

    expect(harness.sessionsCreated).toEqual([]);
    expect(JSON.stringify(res)).toContain("Could not start the reactivation");
  });
});

describe("what changed since the email was sent stops the sale", () => {
  it.each([
    [
      "the price was archived",
      () => {
        harness.subscription = canceledSubscription({
          items: { data: [{ price: livePrice({ active: false }), quantity: 1 }] },
        });
      },
      "no longer available",
    ],
    [
      "the last payment was refunded",
      () => {
        harness.lastCharge.refunded = true;
      },
      "no longer available",
    ],
    [
      "the customer was deleted",
      () => {
        harness.subscription = canceledSubscription({ customer: { id: "cus_1", deleted: true } });
      },
      "no longer available",
    ],
    [
      "the customer already has the plan again",
      () => {
        harness.current = [held("trialing", livePrice().id)];
      },
      "already have this subscription",
    ],
    [
      "the customer has the old plan's second price again",
      () => {
        harness.subscription = canceledSubscription({
          items: {
            data: [
              { price: livePrice(), quantity: 1 },
              { price: livePrice({ id: "price_addon" }), quantity: 1 },
            ],
          },
        });
        harness.current = [held("active", "price_addon")];
      },
      "already have this subscription",
    ],
    [
      "the customer has it again, past due",
      () => {
        harness.current = [held("past_due", livePrice().id)];
      },
      "already have this subscription",
    ],
  ])("%s", async (_label, change, message) => {
    seedSequence();
    change();
    expect(JSON.stringify(await post(await resubscribeToken()))).toContain(message);
    expect(harness.sessionsCreated).toEqual([]);
  });

  it("the merchant turned win-back off", async () => {
    seedSequence();
    sqlite.prepare("UPDATE accounts SET winback_notifications_enabled = 0").run();
    const token = await resubscribeToken();
    expect(await load(token)).toEqual({ state: "ended", merchantName: "Acme" });
    await post(token);
    expect(harness.subscriptionsRetrieved).toEqual([]);
    expect(harness.sessionsCreated).toEqual([]);
  });

  it("sells every item, and a metered one without a quantity", async () => {
    seedSequence();
    harness.subscription = canceledSubscription({
      items: {
        data: [
          { price: livePrice(), quantity: 2 },
          { price: livePrice({ id: "price_usage", recurring: { usage_type: "metered" } }) },
        ],
      },
    });
    await post(await resubscribeToken());
    expect(harness.sessionsCreated[0].line_items).toEqual([
      { price: "price_pro", quantity: 2 },
      { price: "price_usage" },
    ]);
  });
});

describe("sequences that must not reach Stripe", () => {
  it.each([
    ["reactivated", "handled"],
    ["resolved", "ended"],
  ])("a %s sequence renders %s and creates no session", async (status, state) => {
    seedSequence({ status });
    const token = await resubscribeToken();

    expect(await load(token)).toEqual({ state, merchantName: "Acme" });
    await post(token);
    expect(harness.sessionsCreated).toEqual([]);
  });

  it("a demo account refuses at the Stripe-call gate", async () => {
    seedAccount("demo_teamflow", "c_demo");
    seedSequence({ id: "wb_demo", accountId: "demo_teamflow", connectionId: "c_demo" });
    const token = await resubscribeToken({ sequenceId: "wb_demo", accountId: "demo_teamflow" });

    const res = await post(token);

    expect(harness.sessionsCreated).toEqual([]);
    expect(harness.subscriptionsRetrieved).toEqual([]);
    expect(JSON.stringify(res)).toContain("demo account");
  });
});
