import { createRequire } from "node:module";

import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EVENT_TYPES, type EventType } from "~/lib/integrations/events";
import { disputes, expiringCardAlerts, winBackSequences } from "~/db/schema";
import { drizzle } from "drizzle-orm/better-sqlite3";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { ENCRYPTION } from "./helpers/integrations";
import { makeRateLimiterNamespace } from "./helpers/rate-limiter";
import { addAccount, addFailedPayment } from "./helpers/seed";

// The Zapier app's own code, run against the real /api/v1. `z.request` here does what Zapier's does with it: adds the key,
// calls, and puts a refusal through the app's own words.

type Fields = Record<string, unknown>;
type Call<T> = (z: object, bundle: object) => Promise<T>;
interface Trigger {
  key: string;
  operation: {
    performSubscribe: Call<Fields>;
    performUnsubscribe: Call<unknown>;
    performList: Call<Fields[]>;
    perform: (z: object, bundle: object) => Fields[];
    sample: Fields & { type: EventType };
    outputFields: { key: string }[];
  };
}
const load = createRequire(new URL("../integrations/zapier/", import.meta.url));
const { triggers } = load("./lib/triggers.js") as { triggers: Record<string, Trigger> };
const { findCustomer } = load("./lib/find-customer.js") as {
  findCustomer: { operation: { perform: Call<Fields[]>; sample: Fields } };
};
const authentication = load("./lib/authentication.js") as {
  authentication: { test: { url: string } };
  addKey: (request: ZapierRequest, z: object, bundle: object) => ZapierRequest;
  explainRefusal: (response: object, z: object) => { data: unknown };
};

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { integrationApiReply } = await import("~/lib/integrations/api.server");
const { createIntegrationKey } = await import("~/lib/integrations/keys.server");
const { readEventData } = await import("~/lib/integrations/payload.server");

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];
let env: Env;
let bundle: Record<string, unknown> & { authData: { apiKey: string } };

interface ZapierRequest {
  url: string;
  method?: string;
  body?: unknown;
  params?: Record<string, string>;
  headers?: Record<string, string>;
  skipThrowForStatus?: boolean;
}

const errors = {
  Error: class extends Error {},
  ExpiredAuthError: class extends Error {},
  ThrottledError: class extends Error {},
};
const z = {
  errors,
  request: async (options: ZapierRequest) => {
    const request = authentication.addKey({ headers: {}, ...options }, z, bundle);
    const url = new URL(request.url);
    for (const [name, value] of Object.entries(options.params ?? {}))
      url.searchParams.set(name, value);
    const response = await integrationApiReply(
      new Request(url, {
        method: request.method ?? "GET",
        headers: { "Content-Type": "application/json", ...request.headers },
        body: request.body ? JSON.stringify(request.body) : undefined,
      }),
      env,
      url,
    );
    const content = await response.text();
    return authentication.explainRefusal(
      {
        status: response.status,
        content,
        data: JSON.parse(content),
        getHeader: (name: string) => response.headers.get(name),
        skipThrowForStatus: options.skipThrowForStatus,
        throwForStatus: () => {
          if (!response.ok) throw new Error(content);
        },
      },
      z,
    );
  },
};

const now = () => new Date();

beforeEach(async () => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  env = { ...ENCRYPTION, RATE_LIMITER: makeRateLimiterNamespace() } as unknown as Env;
  addAccount(sqlite, { name: "Acme" });
  bundle = { authData: { apiKey: await createIntegrationKey(db, "acct_1", "Zapier") } };
});

/** One row a trigger of each kind is about. */
function seedAll() {
  const run = drizzle(sqlite);
  const who = {
    accountId: "acct_1",
    stripeCustomerId: "cus_1",
    customerEmail: "buyer@example.test",
  };
  for (const status of ["recovered", "failed_unrecovered", "active"])
    addFailedPayment(sqlite, { id: `fp_${status}`, status, detectedAt: now() });
  for (const state of ["resolved_won", "resolved_lost", "pending_review"])
    run
      .insert(disputes)
      .values({
        ...who,
        id: state,
        stripeDisputeId: `dp_${state}`,
        stripeChargeId: "ch_1",
        amountCents: 4200,
        currency: "usd",
        reason: "fraudulent",
        status: "won",
        state,
        createdAt: now(),
      })
      .run();
  run
    .insert(expiringCardAlerts)
    .values({ ...who, id: "card", expiresMonth: 2, expiresYear: 2030, createdAt: now() })
    .run();
  run
    .insert(winBackSequences)
    .values({
      ...who,
      id: "wb",
      stripeSubscriptionId: "sub_1",
      amountCents: 900,
      currency: "usd",
      status: "won_back",
      createdAt: now(),
      reactivatedAt: now(),
    })
    .run();
}

const all = Object.values(triggers);

describe("every trigger", () => {
  it.each(all.map((t) => [t.key, t] as const))("%s: on, sent, and off", async (_key, trigger) => {
    const { performSubscribe, performUnsubscribe, performList, perform, sample, outputFields } =
      trigger.operation;
    expect(EVENT_TYPES).toContain(sample.type);

    const subscribed = await performSubscribe(z, {
      ...bundle,
      targetUrl: "https://hooks.zapier.com/hooks/standard/1/a/",
    });
    const rows = () => sqlite.prepare("SELECT events FROM integrations").all();
    expect(rows()).toEqual([{ events: JSON.stringify([sample.type]) }]);

    seedAll();
    const found = (await performList(z, bundle))[0]!;
    // The made-up example and the field names match what really arrives.
    const known = new Set(outputFields.map((f) => f.key));
    expect(Object.keys(found).filter((key) => !known.has(key))).toEqual([]);
    expect(
      Object.keys(sample)
        .filter((key) => !(key in found))
        .filter((key) => key !== "recovered_amount_text"),
    ).toEqual([]);
    expect(found.customer_email).toBe("buyer@example.test");

    const sent = {
      id: "evt",
      type: sample.type,
      timestamp: now().toISOString(),
      data: await readEventData(
        db,
        "acct_1",
        "https://foxhoundapp.test",
        sample.type,
        String(found[Object.keys(sample)[3]!]),
      ),
    };
    expect(perform(z, { ...bundle, cleanedRequest: sent })).toMatchObject([
      { id: "evt", url: expect.stringContaining("/open?") },
    ]);
    expect(perform(z, { ...bundle, cleanedRequest: { ...sent, type: "test" } })).toEqual([]);

    await performUnsubscribe(z, { ...bundle, subscribeData: subscribed });
    expect(rows()).toEqual([]);
    // Removed in Foxhound first: turning the Zap off still works.
    await performUnsubscribe(z, { ...bundle, subscribeData: subscribed });
    // Foxhound could not answer: Zapier is told, and tries again.
    const down = {
      ...z,
      request: async () => ({
        status: 503,
        throwForStatus: () => {
          throw new Error("down");
        },
      }),
    };
    await expect(
      performUnsubscribe(down, { ...bundle, subscribeData: subscribed }),
    ).rejects.toThrow("down");
  });

  it("a payment's amount is a number a spreadsheet can add up", async () => {
    seedAll();
    const [found] = await triggers.payment_failed!.operation.performList(z, bundle);
    expect(found).toMatchObject({ amount: 5000, amount_decimal: 50, amount_text: "$50.00" });
  });
});

describe("Find Customer", () => {
  const find = (email: string) =>
    findCustomer.operation.perform(z, { ...bundle, inputData: { email } });

  it("sums one customer up, and finds nobody rather than an empty somebody", async () => {
    seedAll();
    const [found] = await find(" Buyer@Example.test ");
    expect(found).toMatchObject({
      id: "buyer@example.test",
      recovering_payments: 1,
      recent_failed_payments: 3,
      open_disputes: 1,
      recent_disputes: 3,
      card_expires: "02/2030",
    });
    expect(Object.keys(found!).sort()).toEqual(Object.keys(findCustomer.operation.sample).sort());
    // The counts are of every payment, not only the newest ten the answer lists.
    for (let i = 0; i < 12; i++)
      addFailedPayment(sqlite, {
        id: `more_${i}`,
        status: "active",
        customerEmail: "buyer@example.test",
        detectedAt: now(),
      });
    expect((await find("buyer@example.test"))[0]).toMatchObject({ recovering_payments: 13 });
    expect(await find("nobody@example.test")).toEqual([]);
  });
});

describe("a refusal", () => {
  it("a bad key asks for a new one, and anything else is in Foxhound's words", async () => {
    await expect(
      triggers.payment_failed!.operation.performSubscribe(z, { ...bundle, targetUrl: "http://x" }),
    ).rejects.toThrow("Enter a public web address starting with https://");
    bundle.authData.apiKey = "fox_api_wrong";
    await expect(z.request({ url: authentication.authentication.test.url })).rejects.toBeInstanceOf(
      errors.ExpiredAuthError,
    );
  });
});
