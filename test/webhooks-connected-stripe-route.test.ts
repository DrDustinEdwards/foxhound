import { createHmac } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";

// Drives the real connected-account webhook route with a real HMAC-SHA256 signature (the verifier is not
// mocked): non-POST 405, no secret 500, bad or stale signature 400, processing error 500, valid event 200.

const ACCOUNT_ID = "acc_connected";
const CONNECTION_ID = "conn_1";
const STRIPE_USER_ID = "acct_connected_1";
const WEBHOOK_SECRET = "whsec_test_connected";
const RECEIVED_AT = new Date("2026-08-26T05:00:00.000Z");

const harness = vi.hoisted(() => ({
  db: null as unknown,
  sqlite: null as unknown,
  failNextCommit: false,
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
    // The whole batch commits atomically or not at all, as the money DO does.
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

// The error lines the route writes; each is also a Sentry report (site-runtime ./log).
let errorLines: string[] = [];
const reported = () => errorLines.filter((line) => line.includes('"event":"stripe_webhook')).length;

const { action } = await import("~/routes/webhooks/stripe");
const { cloudflareContext } = await import("@dustinedwards/site-runtime/context");
const schema = await import("~/db/schema");

/** `payout.paid` is a type the processor does not handle, so it takes the claim-only branch. */
function connectedEvent(
  eventId: string,
  account: string | null = STRIPE_USER_ID,
  livemode?: boolean,
) {
  return JSON.stringify({
    id: eventId,
    ...(livemode === undefined ? {} : { livemode }),
    type: "payout.paid",
    account,
    created: Math.floor(RECEIVED_AT.getTime() / 1000),
    data: { object: { id: "po_1", object: "payout" } },
  });
}

/** Sign a payload the way Stripe signs it: v1 is a hex HMAC-SHA256 over
 *  `${timestamp}.${payload}` keyed on the endpoint's signing secret. */
function stripeSignature(payload: string, secret: string, timestampSec: number): string {
  const mac = createHmac("sha256", secret).update(`${timestampSec}.${payload}`).digest("hex");
  return `t=${timestampSec},v1=${mac}`;
}

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

/** Drive the real route action; `secret` has no default so `undefined` means "no secret configured". */
function call(
  request: Request,
  secret: string | undefined,
  testSecret?: string,
  appSecret?: string,
  appTestSecret?: string,
): Promise<Response> {
  const env = {
    STRIPE_WEBHOOK_SECRET: secret,
    STRIPE_TEST_WEBHOOK_SECRET: testSecret,
    STRIPE_APP_WEBHOOK_SECRET: appSecret,
    STRIPE_APP_TEST_WEBHOOK_SECRET: appTestSecret,
    STRIPE_SECRET_KEY: "sk_test_connected",
  } as unknown as Env;
  const context = {
    get: (key: unknown) => {
      if (key !== cloudflareContext) throw new Error("unexpected context key");
      return { env, ctx: {} as ExecutionContext };
    },
  };
  return action({ request, context } as never) as Promise<Response>;
}

function webhookRequest(payload: string, signature: string, method = "POST"): Request {
  return new Request("https://app.foxhoundapp.com/webhooks/stripe", {
    method,
    body: method === "GET" ? undefined : payload,
    headers: signature ? { "stripe-signature": signature } : {},
  });
}

/** A correctly signed POST of `payload`, which is the only thing Stripe ever sends. */
function signedRequest(payload: string, secret = WEBHOOK_SECRET, timestampSec = nowSec()): Request {
  return webhookRequest(payload, stripeSignature(payload, secret, timestampSec));
}

async function seed({ connected = true }: { connected?: boolean } = {}) {
  const { sqlite, db } = createInMemoryDb();
  harness.db = db;
  harness.sqlite = sqlite;
  await db
    .insert(schema.accounts)
    .values({ id: ACCOUNT_ID, name: "Connected Co", createdAt: RECEIVED_AT });
  if (connected) {
    await db.insert(schema.stripeConnections).values({
      id: CONNECTION_ID,
      accountId: ACCOUNT_ID,
      stripeUserId: STRIPE_USER_ID,
      isPrimary: true,
      connectedAt: RECEIVED_AT,
      createdAt: RECEIVED_AT,
    });
  }
  return db;
}

beforeEach(() => {
  harness.failNextCommit = false;
  errorLines = [];
  vi.spyOn(console, "error").mockImplementation(
    (line: unknown) => void errorLines.push(String(line)),
  );
});

describe("connected webhook: the method and configuration rungs", () => {
  it("answers a non-POST with 405 and claims nothing", async () => {
    const db = await seed();
    const res = await call(webhookRequest("", "", "GET"), WEBHOOK_SECRET);
    expect(res.status).toBe(405);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(0);
  });

  it("answers 500 when the signing secret is unset, so Stripe retries rather than losing the event", async () => {
    const db = await seed();
    const payload = connectedEvent("evt_no_secret");
    const res = await call(signedRequest(payload), undefined);
    // Fail closed: a misconfiguration must not read as a handled event.
    expect(res.status).toBe(500);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(0);
  });
});

describe("connected webhook: the signature rung, against a real HMAC", () => {
  it("rejects a POST carrying no stripe-signature header at all", async () => {
    const db = await seed();
    const res = await call(webhookRequest(connectedEvent("evt_unsigned"), ""), WEBHOOK_SECRET);
    expect(res.status).toBe(400);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(0);
  });

  it("rejects a correctly signed POST older than Stripe's default 300s replay window", async () => {
    const db = await seed();
    const stale = signedRequest(connectedEvent("evt_stale"), WEBHOOK_SECRET, nowSec() - 301);
    const res = await call(stale, WEBHOOK_SECRET);
    expect(res.status).toBe(400);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(0);
  });
});

describe("connected webhook: the sandbox endpoint's secret on the same URL", () => {
  const TEST_SECRET = "whsec_test_sandbox";

  it("accepts an event the sandbox endpoint signed, and still the live endpoint's", async () => {
    const db = await seed();
    const sandbox = await call(
      signedRequest(connectedEvent("evt_sandbox", STRIPE_USER_ID, false), TEST_SECRET),
      WEBHOOK_SECRET,
      TEST_SECRET,
    );
    expect(sandbox.status).toBe(200);
    const live = await call(signedRequest(connectedEvent("evt_live")), WEBHOOK_SECRET, TEST_SECRET);
    expect(live.status).toBe(200);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(2);
  });

  it("refuses the sandbox endpoint's signature until its secret is set, and a third secret's always", async () => {
    const db = await seed();
    const payload = connectedEvent("evt_sandbox_unset");
    expect((await call(signedRequest(payload, TEST_SECRET), WEBHOOK_SECRET)).status).toBe(400);
    expect(
      (await call(signedRequest(payload, "whsec_other"), WEBHOOK_SECRET, TEST_SECRET)).status,
    ).toBe(400);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(0);
  });

  it.each([undefined, true])(
    "refuses a sandbox-signed event that says livemode %s, so that secret cannot reach the live ledger",
    async (livemode) => {
      const db = await seed();
      const res = await call(
        signedRequest(connectedEvent("evt_forged", STRIPE_USER_ID, livemode), TEST_SECRET),
        WEBHOOK_SECRET,
        TEST_SECRET,
      );
      expect(res.status).toBe(400);
      expect(await db.select().from(schema.webhookEvents)).toHaveLength(0);
    },
  );

  it("accepts a test-mode event the app account's test-mode endpoint signed, and never a live one from it", async () => {
    const APP_TEST_SECRET = "whsec_app_test_mode";
    const db = await seed();
    const signed = (id: string, livemode: boolean | undefined) =>
      call(
        signedRequest(connectedEvent(id, STRIPE_USER_ID, livemode), APP_TEST_SECRET),
        WEBHOOK_SECRET,
        undefined,
        undefined,
        APP_TEST_SECRET,
      );
    expect((await signed("evt_test_mode", false)).status).toBe(200);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(1);
    expect((await signed("evt_test_forged", true)).status).toBe(400);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(1);
  });

  it("works with only the sandbox endpoint's secret set", async () => {
    await seed();
    const res = await call(
      signedRequest(connectedEvent("evt_only_sandbox", STRIPE_USER_ID, false), TEST_SECRET),
      undefined,
      TEST_SECRET,
    );
    expect(res.status).toBe(200);
  });
});

describe("connected webhook: the app publishing account's live endpoint on the same URL", () => {
  const APP_SECRET = "whsec_app_live";

  it("accepts an event the app's live endpoint signed alongside the other two, and refuses it until set", async () => {
    const db = await seed();
    const payload = connectedEvent("evt_app_live");
    expect((await call(signedRequest(payload, APP_SECRET), WEBHOOK_SECRET)).status).toBe(400);
    const res = await call(
      signedRequest(payload, APP_SECRET),
      WEBHOOK_SECRET,
      "whsec_t",
      APP_SECRET,
    );
    expect(res.status).toBe(200);
    const live = await call(
      signedRequest(connectedEvent("evt_live2")),
      WEBHOOK_SECRET,
      "whsec_t",
      APP_SECRET,
    );
    expect(live.status).toBe(200);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(2);
  });
});

describe("connected webhook: the processing rung", () => {
  it("answers 500 and claims NOTHING when the money batch fails", async () => {
    const db = await seed();
    harness.failNextCommit = true;

    const res = await call(signedRequest(connectedEvent("evt_batch_fails")), WEBHOOK_SECRET);

    expect(res.status).toBe(500);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(0);
    expect(reported()).toBe(1);
  });

  it("the redelivery after that failure then claims exactly once", async () => {
    const db = await seed();
    const payload = connectedEvent("evt_retry_once");

    harness.failNextCommit = true;
    expect((await call(signedRequest(payload), WEBHOOK_SECRET)).status).toBe(500);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(0);

    harness.failNextCommit = false;
    const retry = await call(signedRequest(payload), WEBHOOK_SECRET);
    expect(retry.status).toBe(200);
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(1);
  });
});

describe("connected webhook: a valid event", () => {
  it("answers 200 and commits the claim row against the connected account", async () => {
    const db = await seed();
    const res = await call(signedRequest(connectedEvent("evt_valid")), WEBHOOK_SECRET);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, outcome: "ignored" });

    const rows = await db.select().from(schema.webhookEvents);
    expect(rows).toHaveLength(1);
    expect(rows[0].stripeEventId).toBe("evt_valid");
    expect(rows[0].eventType).toBe("payout.paid");
    // Resolved through stripe_connections, not taken from the request.
    expect(rows[0].accountId).toBe(ACCOUNT_ID);
    expect(rows[0].processed).toBe(true);
    expect(reported()).toBe(0);
  });

  it("a redelivery of the same event id is a duplicate, not a second claim", async () => {
    const db = await seed();
    const payload = connectedEvent("evt_replayed");

    expect((await call(signedRequest(payload), WEBHOOK_SECRET)).status).toBe(200);
    const second = await call(signedRequest(payload), WEBHOOK_SECRET);

    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ received: true, outcome: "duplicate" });
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(1);
  });

  it("claims an event for a Stripe account no connection holds against no account, and ignores it", async () => {
    const db = await seed({ connected: false });
    const res = await call(signedRequest(connectedEvent("evt_unknown_account")), WEBHOOK_SECRET);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, outcome: "ignored" });
    const rows = await db.select().from(schema.webhookEvents);
    expect(rows).toHaveLength(1);
    expect(rows[0].stripeEventId).toBe("evt_unknown_account");
    expect(rows[0].accountId).toBeNull();
    // The same event again is ignored the same way and claims nothing new.
    const again = await call(signedRequest(connectedEvent("evt_unknown_account")), WEBHOOK_SECRET);
    expect(await again.json()).toEqual({ received: true, outcome: "ignored" });
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(1);
  });

  it("ignores an event carrying no connected account, without claiming", async () => {
    const db = await seed();
    const res = await call(signedRequest(connectedEvent("evt_no_account", null)), WEBHOOK_SECRET);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, outcome: "ignored" });
    expect(await db.select().from(schema.webhookEvents)).toHaveLength(0);
  });
});
