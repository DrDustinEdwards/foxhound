import type Stripe from "stripe";
import { beforeEach, vi } from "vitest";

import { createInMemoryDb } from "./inmemory-db";

// The world of the one-time payment tests: the real webhook processor and recovery tick over an in-memory database,
// with the connected account's Stripe faked from `pis`. Imported before the modules under test, so they load mocked.

export const ACCOUNT_ID = "acc_one_time";
export const CONNECTION_ID = "conn_one_time";
export const NOW = new Date("2026-12-10T12:00:00.000Z");
export const NOW_S = Math.floor(NOW.getTime() / 1000);

interface FakePi {
  status: string;
  /** Set with status "canceled": who canceled it, as Stripe reports it. */
  cancellation_reason?: string | null;
  customer?: string | null;
  receipt_email?: string | null;
  billingEmail?: string | null;
  /** The PaymentIntent pays this invoice. */
  invoice?: string;
  session?: {
    customer_details?: { email?: string; name?: string };
    status?: string;
    cancel_url?: string | null;
    payment_link?: string | null;
  } | null;
  /** Stripe refused the attempt itself. */
  blocked?: boolean;
  /** The issuer's reason on the declined charge. */
  declined?: string;
  amount?: number;
  metadata?: Record<string, string>;
  /** The charge was refunded in full. */
  refunded?: boolean;
}

const world = vi.hoisted(() => ({
  db: null as unknown,
  seen: new Set<string>(),
  pis: {} as Record<string, unknown>,
  customers: {} as Record<string, { email: string | null; name: string | null }>,
  /** Invoices by id, with their subscription's status when they bill one. */
  invoices: {} as Record<string, { status: string; subscription?: string }>,
  stripeDown: false,
  /** Set to make Stripe's search fail with an error of this type. */
  searchError: "",
}));
export const harness = world;
export const pis = harness.pis as Record<string, FakePi>;

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/money/execute", async () => ({
  executeMoneyWrite: (await import("./inmemory-db")).moneyWriteOn(
    () => harness.db,
    () => harness.seen,
  ),
}));

vi.mock("~/lib/recovery/merchant-notification.server", () => ({
  sendRecoveryNotification: async () => {},
}));

function fakePi(id: string): FakePi {
  if (harness.stripeDown) throw new Error("stripe is down");
  const pi = pis[id];
  if (!pi) throw new Error(`no such payment_intent ${id}`);
  return pi;
}

function paymentIntent(id: string) {
  const pi = fakePi(id);
  const amount = pi.amount ?? 2000;
  return {
    id,
    status: pi.status,
    cancellation_reason: pi.cancellation_reason ?? null,
    amount,
    amount_received: amount,
    currency: "usd",
    created: NOW_S + Object.keys(pis).indexOf(id),
    metadata: pi.metadata ?? {},
    customer: pi.customer ?? null,
    receipt_email: pi.receipt_email ?? null,
    latest_charge: {
      created: NOW_S + 300,
      billing_details: { email: pi.billingEmail ?? null, name: null },
      outcome: pi.blocked
        ? { type: "blocked", reason: "highest_risk_level" }
        : { type: "issuer_declined", reason: pi.declined ?? "insufficient_funds" },
      refunded: pi.refunded ?? false,
      balance_transaction: { id: "txn_1", fee: 59, net: 1941, currency: "usd" },
    },
  };
}

vi.mock("~/lib/stripe/encryption", () => ({ decryptToken: async () => "sk_test_connected" }));
vi.mock("~/lib/stripe/client", () => ({
  getConnectedStripe: () => ({
    invoices: {
      retrieve: async (id: string) => {
        const invoice = harness.invoices[id];
        if (harness.stripeDown || !invoice) throw new Error(`no such invoice ${id}`);
        const status = invoice.subscription;
        return {
          id,
          status: invoice.status,
          parent: status ? { subscription_details: { subscription: status } } : null,
        };
      },
    },
    // A subscription's id here is its status.
    subscriptions: { retrieve: async (status: string) => ({ id: status, status }) },
    invoicePayments: {
      list: async (params: { payment?: { payment_intent?: string } }) => {
        const invoice = fakePi(params.payment?.payment_intent ?? "").invoice;
        return { data: invoice ? [{ invoice }] : [] };
      },
    },
    paymentIntents: {
      retrieve: async (id: string) => paymentIntent(id),
      // Every PaymentIntent of the account (or of one customer), as if all were made just after the failure.
      list: async (params: { customer?: string }) => ({
        data: Object.keys(pis)
          .map(paymentIntent)
          .filter((pi) => !params.customer || pi.customer === params.customer),
      }),
      // Reads the query's `metadata["key"]:"value"` terms.
      // Iterable over every page, as stripe-node's list and search results are.
      search: async function* ({ query }: { query: string }) {
        if (harness.searchError) {
          throw Object.assign(new Error("search refused"), { type: harness.searchError });
        }
        const terms = [...query.matchAll(/metadata\["(\w+)"\]:"((?:\\.|[^"\\])*)"/g)];
        yield* Object.keys(pis)
          .map(paymentIntent)
          .filter((pi) =>
            terms.every(([, key, value]) => pi.metadata[key] === value.replace(/\\(.)/g, "$1")),
          );
      },
    },
    checkout: {
      sessions: {
        list: async (params: { payment_intent: string }) => {
          const session = fakePi(params.payment_intent).session;
          return { data: session ? [session] : [] };
        },
      },
    },
    customers: {
      retrieve: async (id: string) => harness.customers[id] ?? { deleted: true },
    },
    // A Payment Link is active unless its id says it was deactivated.
    paymentLinks: {
      retrieve: async (id: string) => ({
        id,
        active: !id.includes("inactive"),
        url: `https://buy.stripe.com/${id}`,
      }),
    },
  }),
  getStripe: () => {
    throw new Error("platform stripe must not be used here");
  },
}));

export const { processConnectedWebhook } = await import("~/lib/webhooks/process");
export const schema = await import("~/db/schema");

let eventSeq = 0;
export function piEvent(
  type: "payment_failed" | "succeeded" | "canceled",
  id: string,
  object: Record<string, unknown> = {},
  createdS = NOW_S,
): Stripe.Event {
  eventSeq += 1;
  return {
    id: `evt_${eventSeq}`,
    type: `payment_intent.${type}`,
    account: "acct_connected_1",
    created: createdS,
    data: { object: { id, amount: 2000, amount_received: 2000, currency: "usd", ...object } },
  } as unknown as Stripe.Event;
}

export const failed = (id: string, object: Record<string, unknown> = {}, createdS = NOW_S) =>
  processConnectedWebhook({} as Env, piEvent("payment_failed", id, object, createdS), NOW);
export const paidLater = (id: string, object: Record<string, unknown> = {}) =>
  processConnectedWebhook(
    {} as Env,
    piEvent("succeeded", id, object, NOW_S + 600),
    new Date(NOW.getTime() + 600_000),
  );

export async function seed(account: Partial<typeof schema.accounts.$inferInsert> = {}) {
  const { db } = createInMemoryDb();
  harness.db = db;
  await db.insert(schema.accounts).values({
    recoveryStartedAt: NOW,
    liveSendsEnabled: true,
    id: ACCOUNT_ID,
    name: "One Time Co",
    createdAt: NOW,
    ...account,
  });
  await db.insert(schema.stripeConnections).values({
    id: CONNECTION_ID,
    accountId: ACCOUNT_ID,
    stripeUserId: "acct_connected_1",
    isPrimary: true,
    stripeAccessToken: "cipher",
    connectedAt: NOW,
    createdAt: NOW,
  });
  return db;
}
export type Db = Awaited<ReturnType<typeof seed>>;
export const payments = (db: Db) => db.select().from(schema.failedPayments);
export const steps = (db: Db) => db.select().from(schema.recoverySteps);
export const recoveries = (db: Db) => db.select().from(schema.recoveredPayments);

beforeEach(() => {
  harness.db = null;
  harness.seen = new Set<string>();
  harness.stripeDown = false;
  harness.searchError = "";
  for (const key of Object.keys(pis)) delete pis[key];
  harness.customers = {};
  harness.invoices = {};
});
