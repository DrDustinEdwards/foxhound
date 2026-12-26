import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";

// The real route action: a failed dispatch must not claim the event (the claim rides the same atomic money batch as the status update).

const ACCOUNT_ID = "acc_platform";
const BILLING_INVOICE_ID = "binv_1";
const RECEIVED_AT = new Date("2026-08-01T05:00:00.000Z");

const harness = vi.hoisted(() => ({
  db: null as unknown,
  sqlite: null as unknown,
  event: null as unknown,
  signatureValid: true,
  failNextCommit: false,
  finalize: vi.fn(
    async (_env: Env, _input: unknown) => ({ ok: true }) as { ok: boolean; error?: string },
  ),
}));

vi.mock("~/lib/billing/platform-customer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/billing/platform-customer")>()),
  finalizeBillingSetupSession: (env: Env, input: unknown) => harness.finalize(env, input),
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/money/execute", () => ({
  executeMoneyWrite: async (
    _env: Env,
    write: { build: (db: unknown) => unknown[] },
  ): Promise<{ applied: boolean }> => {
    const sqlite = harness.sqlite as { exec: (s: string) => void };
    const batch = write.build(harness.db);
    // The whole batch commits atomically or not at all, like the money DO.
    sqlite.exec("BEGIN");
    try {
      for (const stmt of batch) await (stmt as Promise<unknown>);
      if (harness.failNextCommit) throw new Error("d1 batch failed");
      sqlite.exec("COMMIT");
      return { applied: true };
    } catch (err) {
      sqlite.exec("ROLLBACK");
      // A UNIQUE violation is the replay case: an idempotent no-op, not an error.
      if (String(err).includes("UNIQUE")) return { applied: false };
      throw err;
    }
  },
}));

vi.mock("~/lib/stripe/client", () => ({
  getStripe: () => ({
    webhooks: {
      constructEventAsync: async () => {
        if (!harness.signatureValid) throw new Error("bad signature");
        return harness.event as Stripe.Event;
      },
    },
  }),
}));

const draftHeld = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("~/lib/disputes/redraft.server", () => ({ draftDisputesHeldFor: draftHeld }));

const { action } = await import("~/routes/webhooks/stripe-platform");
const { cloudflareContext } = await import("@dustinedwards/site-runtime/context");
const schema = await import("~/db/schema");

const PLATFORM_CUSTOMER = "cus_platform_1";

function invoicePaidEvent(
  eventId: string,
  billingInvoiceId: string | null,
  type = "invoice.paid",
  over: { account?: string; customer?: string; invoiceId?: string } = {},
): Stripe.Event {
  return {
    id: eventId,
    type,
    ...(over.account ? { account: over.account } : {}),
    data: {
      object: {
        id: over.invoiceId ?? "in_platform_1",
        customer: over.customer ?? PLATFORM_CUSTOMER,
        hosted_invoice_url: "https://pay.stripe.com/platform",
        metadata: billingInvoiceId ? { billing_invoice_id: billingInvoiceId } : {},
      },
    },
  } as unknown as Stripe.Event;
}

/** Drive the real route action with a POST and a stubbed request context. */
function post(): Promise<Response> {
  const env = { STRIPE_PLATFORM_WEBHOOK_SECRET: "whsec_test" } as unknown as Env;
  const context = {
    get: (key: unknown) => {
      if (key !== cloudflareContext) throw new Error("unexpected context key");
      return { env, ctx: {} as ExecutionContext };
    },
  };
  const request = new Request("https://app.foxhoundapp.com/webhooks/stripe-platform", {
    method: "POST",
    body: "{}",
    headers: { "stripe-signature": "t=1,v1=sig" },
  });
  return action({ request, context } as never) as Promise<Response>;
}

async function seed(stripeInvoiceId: string | null = null) {
  const { sqlite, db } = createInMemoryDb();
  harness.db = db;
  harness.sqlite = sqlite;
  await db.insert(schema.accounts).values({
    id: ACCOUNT_ID,
    name: "Platform Co",
    platformStripeCustomerId: PLATFORM_CUSTOMER,
    createdAt: RECEIVED_AT,
  });
  await db.insert(schema.billingInvoices).values({
    id: BILLING_INVOICE_ID,
    accountId: ACCOUNT_ID,
    currency: "usd",
    periodStart: new Date("2026-07-01T00:00:00.000Z"),
    periodEnd: new Date("2026-08-01T00:00:00.000Z"),
    status: "finalized",
    totalCents: 2_000,
    stripeInvoiceId,
    idempotencyKey: "billing:acc_platform:usd:2026-07",
    createdAt: RECEIVED_AT,
  });
  return db;
}

beforeEach(() => {
  harness.signatureValid = true;
  harness.failNextCommit = false;
});

describe("platform webhook: a dispatch failure must not claim the event", () => {
  it("returns 5xx and commits no claim when the batch fails, then the redelivery applies exactly once", async () => {
    const db = await seed();
    harness.event = invoicePaidEvent("evt_lost_paid", BILLING_INVOICE_ID);

    harness.failNextCommit = true;
    expect((await post()).status).toBe(500);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(0);
    expect((await db.select().from(schema.billingInvoices))[0].status).toBe("finalized");

    // Stripe redelivers the same event id.
    harness.failNextCommit = false;
    const retry = await post();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ received: true, outcome: "applied" });

    const [invoice] = await db.select().from(schema.billingInvoices);
    expect(invoice.status).toBe("paid");
    expect(invoice.stripeInvoiceId).toBe("in_platform_1");
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(1);

    // And a THIRD delivery is a duplicate no-op, not a second application.
    const third = await post();
    expect(third.status).toBe(200);
    expect(await third.json()).toEqual({ received: true, outcome: "duplicate" });
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(1);
  });
});

describe("platform webhook: out-of-order delivery", () => {
  it("a late invoice.finalized never moves a paid invoice back, and paid does not stamp finalizedAt", async () => {
    const db = await seed();
    harness.event = invoicePaidEvent("evt_paid", BILLING_INVOICE_ID);
    expect(await (await post()).json()).toEqual({ received: true, outcome: "applied" });

    harness.event = invoicePaidEvent("evt_late_finalized", BILLING_INVOICE_ID, "invoice.finalized");
    const late = await post();
    expect(late.status).toBe(200);
    expect(await late.json()).toEqual({ received: true, outcome: "ignored" });

    const [invoice] = await db.select().from(schema.billingInvoices);
    expect(invoice.status).toBe("paid");
    expect(invoice.finalizedAt).toBeNull();
    // Claimed, so a redelivery short-circuits.
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(2);
  });
});

describe("platform webhook: disputes held by an overdue bill", () => {
  it.each([
    ["invoice.payment_failed", 0],
    ["invoice.paid", 1],
    ["invoice.voided", 1],
  ])("%s starts their drafts %i times", async (type, times) => {
    await seed();
    draftHeld.mockClear();
    harness.event = invoicePaidEvent("evt_held", BILLING_INVOICE_ID, type);
    await post();
    await post();
    expect(draftHeld).toHaveBeenCalledTimes(times);
  });
});

describe("platform webhook: events with nothing to apply", () => {
  it("claims and ignores an event whose billing_invoice_id matches no row", async () => {
    const db = await seed();
    harness.event = invoicePaidEvent("evt_unknown_row", "binv_does_not_exist");

    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, outcome: "ignored" });
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(1);
  });
});

describe("platform webhook: only our own invoice for that row is applied", () => {
  // A merchant can read their billing_invoices id and put it in the metadata
  // of an invoice in their own Stripe account. None of these may mark the fee paid.
  it("ignores a connected account's event and leaves no claim for the connected endpoint to trip on", async () => {
    const db = await seed();
    harness.event = invoicePaidEvent("evt_connected", BILLING_INVOICE_ID, "invoice.paid", {
      account: "acct_merchant",
    });
    const res = await post();
    expect(await res.json()).toEqual({ received: true, outcome: "ignored" });
    const [invoice] = await db.select().from(schema.billingInvoices);
    expect(invoice.status).toBe("finalized");
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(0);
  });

  it("ignores an invoice billed to a customer other than the account's platform customer", async () => {
    const db = await seed();
    harness.event = invoicePaidEvent("evt_other_customer", BILLING_INVOICE_ID, "invoice.paid", {
      customer: "cus_someone_else",
    });
    expect(await (await post()).json()).toEqual({ received: true, outcome: "ignored" });
    const [invoice] = await db.select().from(schema.billingInvoices);
    expect(invoice.status).toBe("finalized");
  });

  it("ignores a different Stripe invoice than the one the row names, and never repoints the row", async () => {
    const db = await seed("in_platform_1");
    harness.event = invoicePaidEvent("evt_other_invoice", BILLING_INVOICE_ID, "invoice.paid", {
      invoiceId: "in_forged",
    });
    expect(await (await post()).json()).toEqual({ received: true, outcome: "ignored" });
    const [invoice] = await db.select().from(schema.billingInvoices);
    expect(invoice.status).toBe("finalized");
    expect(invoice.stripeInvoiceId).toBe("in_platform_1");
  });
});

describe("platform webhook: signature", () => {
  it("still rejects a bad signature with a 400, before any claim", async () => {
    const db = await seed();
    harness.event = invoicePaidEvent("evt_bad_sig", BILLING_INVOICE_ID);
    harness.signatureValid = false;

    const res = await post();
    expect(res.status).toBe(400);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(0);
  });
});

describe("platform webhook: a completed card setup", () => {
  const setupEvent = (customer: string): Stripe.Event =>
    ({
      id: "evt_setup",
      type: "checkout.session.completed",
      data: { object: { id: "cs_setup_1", mode: "setup", customer } },
    }) as unknown as Stripe.Event;

  beforeEach(() => harness.finalize.mockClear());

  it("sets the default card from the webhook, so a dropped browser return loses nothing", async () => {
    const db = await seed();
    harness.event = setupEvent(PLATFORM_CUSTOMER);

    const res = await post();

    expect(await res.json()).toEqual({ received: true, outcome: "applied" });
    expect(harness.finalize).toHaveBeenCalledWith(expect.anything(), {
      sessionId: "cs_setup_1",
      expectedCustomerId: PLATFORM_CUSTOMER,
    });
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(1);
  });

  it("answers 500 and claims nothing when the default cannot be set", async () => {
    const db = await seed();
    harness.event = setupEvent(PLATFORM_CUSTOMER);
    harness.finalize.mockResolvedValueOnce({ ok: false, error: "stripe down" });

    expect((await post()).status).toBe(500);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(0);
  });

  it("never touches a customer that is no account's platform customer", async () => {
    await seed();
    harness.event = setupEvent("cus_someone_else");

    expect(await (await post()).json()).toEqual({ received: true, outcome: "ignored" });
    expect(harness.finalize).not.toHaveBeenCalled();
  });
});
