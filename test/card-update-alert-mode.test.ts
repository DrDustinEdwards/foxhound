import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import { createInMemoryDb } from "./helpers/inmemory-db";

// /p/:token alert mode (an expiring-card alert, no failed payment): it must record no attribution signal.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  sessions: [] as { customerId: string; successUrl: string }[],
  finalized: [] as { sessionId: string; subscriptionId: string | null | undefined }[],
  // What Stripe answers for an invoice read; null makes the read throw.
  invoice: null as { status: string; hosted_invoice_url: string | null } | null,
  invoiceReads: [] as string[],
  subscriptionStatus: "past_due",
}));

vi.mock("~/lib/stripe/connection-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/stripe/connection-client")>()),
  reachConnection: async () => ({
    subscriptions: { retrieve: async () => ({ status: harness.subscriptionStatus }) },
    invoices: {
      retrieve: async (id: string) => {
        harness.invoiceReads.push(id);
        if (!harness.invoice) throw new Error("stripe is down");
        return harness.invoice;
      },
    },
  }),
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/stripe/encryption", () => ({
  decryptToken: async (_env: unknown, cipher: string) => `plain:${cipher}`,
}));

vi.mock("~/lib/card-update/service", () => ({
  createCardUpdateSession: async (input: { customerId: string; successUrl: string }) => {
    harness.sessions.push({ customerId: input.customerId, successUrl: input.successUrl });
    return { url: "https://checkout.stripe.test/s/1" };
  },
  finalizeCardUpdateSession: async (input: {
    sessionId: string;
    subscriptionId?: string | null;
  }) => {
    harness.finalized.push({ sessionId: input.sessionId, subscriptionId: input.subscriptionId });
    return { ok: true, paymentMethodId: "pm_new" };
  },
}));

const { loader, action } = await import("~/routes/utility/card-update");
const { signCardUpdateToken } = await import("~/lib/card-update/token");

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
  harness.sessions = [];
  harness.finalized = [];
  harness.invoice = null;
  harness.invoiceReads = [];
  harness.subscriptionStatus = "past_due";
  sqlite
    .prepare("INSERT INTO accounts (id, name, created_at) VALUES (?, 'Acme', 1000)")
    .run(ACCOUNT);
  sqlite
    .prepare(
      "INSERT INTO stripe_connections (id, account_id, stripe_user_id, is_primary, stripe_access_token, connected_at, created_at) VALUES ('c1', ?, 'acct_s', 1, 'cipher', 1000, 1000)",
    )
    .run(ACCOUNT);
});

function seedAlert(
  id = "al_1",
  opts: { deleted?: boolean; connectionId?: string | null } = {},
): void {
  sqlite
    .prepare(
      "INSERT INTO expiring_card_alerts (id, account_id, stripe_customer_id, customer_email, expires_month, expires_year, created_at, stripe_connection_id, deleted_at) VALUES (?, ?, 'cus_alert', 'buyer@acme.test', 11, 2026, 1000, ?, ?)",
    )
    .run(
      id,
      ACCOUNT,
      opts.connectionId === undefined ? "c1" : opts.connectionId,
      opts.deleted ? 2000 : null,
    );
}

function seedFailedPayment(id = "fp_1", status = "active"): void {
  sqlite
    .prepare(
      "INSERT INTO failed_payments (id, account_id, stripe_event_id, stripe_invoice_id, stripe_customer_id, customer_email, amount_cents, currency, decline_category, status, detected_at, stripe_connection_id, subscription_id) VALUES (?, ?, 'evt', 'in_1', 'cus_fp', 'buyer@acme.test', 9900, 'usd', 'expired', ?, 1000, 'c1', 'sub_1')",
    )
    .run(id, ACCOUNT, status);
}

async function load(token: string, search = ""): Promise<Record<string, unknown>> {
  const res = (await loader({
    context: ctx,
    request: new Request(`https://foxhoundapp.test/p/${token}${search}`),
    params: { token },
  } as never)) as unknown as { data: Record<string, unknown> };
  return res.data;
}

function stepRows() {
  return sqlite.prepare("SELECT id, step_type AS stepType, result FROM recovery_steps").all() as {
    id: string;
    stepType: string;
    result: string | null;
  }[];
}

describe("alert mode saves a card and enters no retry path", () => {
  it("renders ready with no amount, because nothing has failed", async () => {
    seedAlert();
    const token = await signCardUpdateToken(ENV, {
      expiringCardAlertId: "al_1",
      accountId: ACCOUNT,
    });

    const state = await load(token);

    expect(state.state).toBe("ready");
    expect(state.amountCents).toBeUndefined();
    expect(state.currency).toBeUndefined();
  });

  it("opens a Checkout session for the alert's customer", async () => {
    seedAlert();
    const token = await signCardUpdateToken(ENV, {
      expiringCardAlertId: "al_1",
      accountId: ACCOUNT,
    });

    const res = (await action({
      context: ctx,
      request: new Request(`https://foxhoundapp.test/p/${token}`, { method: "POST" }),
      params: { token },
    } as never)) as unknown as Response;

    expect(res.status).toBe(302);
    expect(harness.sessions).toHaveLength(1);
    expect(harness.sessions[0].customerId).toBe("cus_alert");
  });

  it("finalizes with no subscription and writes no recovery step", async () => {
    seedAlert();
    const token = await signCardUpdateToken(ENV, {
      expiringCardAlertId: "al_1",
      accountId: ACCOUNT,
    });

    await expect(load(token, "?session_id=cs_1")).rejects.toMatchObject({ status: 302 });

    expect(harness.finalized).toHaveLength(1);
    expect(harness.finalized[0].subscriptionId).toBeNull();
    // No attribution signal: no recovery_steps row of any kind.
    expect(stepRows()).toEqual([]);
  });

  it("a soft-deleted alert is invalid, not an invitation to update a card", async () => {
    seedAlert("al_1", { deleted: true });
    const token = await signCardUpdateToken(ENV, {
      expiringCardAlertId: "al_1",
      accountId: ACCOUNT,
    });
    expect(await load(token)).toEqual({ state: "invalid" });
  });
});

describe("the failed-payment mode", () => {
  it("still finalizes WITH the subscription and DOES write the attribution signal", async () => {
    seedFailedPayment();
    const token = await signCardUpdateToken(ENV, { failedPaymentId: "fp_1", accountId: ACCOUNT });

    await expect(load(token, "?session_id=cs_1")).rejects.toMatchObject({ status: 302 });

    expect(harness.finalized[0].subscriptionId).toBe("sub_1");
    const steps = stepRows();
    expect(steps).toHaveLength(1);
    expect(steps[0].stepType).toBe("card_update");
    expect(steps[0].result).toBe("card_updated");
  });

  it("a payment whose sequence ran out is still owed, so its link still takes a card", async () => {
    seedFailedPayment("fp_1", "failed_unrecovered");
    const token = await signCardUpdateToken(ENV, { failedPaymentId: "fp_1", accountId: ACCOUNT });
    expect(await load(token)).toMatchObject({ state: "ready", amountCents: 9900 });
  });

  it("opens no card session for a subscription that has ended", async () => {
    seedFailedPayment("fp_1", "failed_unrecovered");
    harness.subscriptionStatus = "canceled";
    const token = await signCardUpdateToken(ENV, { failedPaymentId: "fp_1", accountId: ACCOUNT });
    const res = (await action({
      context: ctx,
      request: new Request(`https://foxhoundapp.test/p/${token}`, { method: "POST" }),
      params: { token },
    } as never)) as unknown as { data: { error: string } };
    expect(res.data.error).toContain("has ended");
    expect(harness.sessions).toEqual([]);
  });

  it("still reports a resolved payment as resolved", async () => {
    seedFailedPayment("fp_1", "recovered");
    const token = await signCardUpdateToken(ENV, { failedPaymentId: "fp_1", accountId: ACCOUNT });
    expect(await load(token)).toEqual({ state: "resolved", merchantName: "Acme" });
  });
});

describe("an invoice the customer pays by hand", () => {
  async function handPaidToken(): Promise<string> {
    seedFailedPayment();
    sqlite.prepare("UPDATE failed_payments SET kind = 'hand_paid_invoice' WHERE id = 'fp_1'").run();
    return signCardUpdateToken(ENV, { failedPaymentId: "fp_1", accountId: ACCOUNT });
  }

  it("shows the pay button without reading Stripe, and the form opens no card session for it", async () => {
    const token = await handPaidToken();
    expect(await load(token)).toMatchObject({
      state: "ready",
      payInvoice: true,
      merchantName: "Acme",
    });
    expect(harness.invoiceReads).toEqual([]);

    const res = (await action({
      context: ctx,
      request: new Request(`https://foxhoundapp.test/p/${token}`, { method: "POST" }),
      params: { token },
    } as never)) as unknown as { init?: { status?: number } };
    expect(res.init?.status).toBe(400);
    expect(harness.sessions).toEqual([]);
  });

  it("sends the pressed button to Stripe's own page for that invoice", async () => {
    harness.invoice = { status: "open", hosted_invoice_url: "https://invoice.stripe.test/i/in_1" };
    const token = await handPaidToken();
    const thrown = (await load(token, "?go=1").catch((r: unknown) => r)) as Response;
    expect(thrown.status).toBe(302);
    expect(thrown.headers.get("Location")).toBe("https://invoice.stripe.test/i/in_1");
    expect(harness.invoiceReads).toEqual(["in_1"]);
    expect(harness.sessions).toEqual([]);
  });

  it.each([
    ["the invoice is no longer open", { status: "paid", hosted_invoice_url: "https://x.test" }],
    ["Stripe gives no page for it", { status: "open", hosted_invoice_url: null }],
    ["Stripe cannot be read", null],
  ])("says the invoice could not be opened when %s", async (_name, invoice) => {
    harness.invoice = invoice;
    const state = await load(await handPaidToken(), "?go=1");
    expect(state).toMatchObject({ state: "ready", payInvoice: true, openFailed: true });
  });
});
