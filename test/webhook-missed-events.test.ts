import type Stripe from "stripe";
import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection } from "./helpers/seed";

// The missed-event sweep replays unclaimed recent events through the real processor, once.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  events: [] as Stripe.Event[],
  listArgs: [] as unknown[],
  onList: () => {},
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/money/execute", async () => ({
  executeMoneyWrite: (await import("./helpers/inmemory-db")).moneyWriteOn(() => harness.db),
}));
vi.mock("~/lib/stripe/encryption", () => ({ decryptToken: async () => "sk_connected" }));
vi.mock("~/lib/stripe/client", () => ({
  getConnectedStripe: () => ({
    events: {
      list: (args: unknown) => {
        harness.listArgs.push(args);
        harness.onList();
        // Stripe filters by type, so the events (ignored-type fixtures) come back once, not per chunk.
        const first = (args as { types: string[] }).types.includes("invoice.payment_succeeded");
        const types = (args as { types: string[] }).types;
        return (async function* () {
          for (const e of harness.events) {
            if (e.type === "customer.created" ? first : types.includes(e.type)) yield e;
          }
        })();
      },
    },
  }),
}));

const { readHistory, pickForReplay, sweepMissedStripeEvents } =
  await import("~/lib/webhooks/missed-events.server");

const STRIPE_X = "acct_stripe_x";
const ACCOUNT_A = "acct_a";
const NOW = new Date("2026-10-29T03:00:00.000Z");

let sqlite: Database.Database;

/** Ignored-type events with no `account`, as a list read with the merchant's own token returns them. */
function event(id: string, created: number): Stripe.Event {
  return {
    id,
    type: "customer.created",
    created,
    livemode: true,
    data: { object: { id: "cus_1" } },
  } as unknown as Stripe.Event;
}

function claims(): { id: string; account: string | null }[] {
  return sqlite
    .prepare(
      "SELECT stripe_event_id AS id, account_id AS account FROM webhook_events ORDER BY rowid",
    )
    .all() as { id: string; account: string | null }[];
}

beforeEach(() => {
  const mem = createInMemoryDb();
  sqlite = mem.sqlite;
  harness.db = mem.db;
  harness.listArgs = [];
  harness.onList = () => {};
  addAccount(sqlite, { id: ACCOUNT_A });
  addConnection(sqlite, { id: "conn_a", accountId: ACCOUNT_A, stripeUserId: STRIPE_X });
  sqlite
    .prepare(
      "INSERT INTO webhook_events (id, stripe_event_id, event_type, received_at, account_id, processed, payload) VALUES (?, ?, ?, ?, ?, 1, '{}')",
    )
    .run("we_1", "evt_delivered", "customer.created", 1_000, ACCOUNT_A);
});

describe("missed-event sweep", () => {
  it("replays only unclaimed events, oldest first, on the connected account, and is idempotent", async () => {
    // Stripe lists newest first.
    harness.events = [
      event("evt_missed_new", 300),
      event("evt_delivered", 200),
      event("evt_missed_old", 100),
    ];

    const first = await sweepMissedStripeEvents({} as Env, NOW);

    expect(harness.listArgs[0]).toMatchObject({
      created: { gte: Math.floor(NOW.getTime() / 1000) - 4 * 86_400 },
    });
    // Noise events are filtered at Stripe, or they fill the per-account cap before an older missed one.
    const listed = (harness.listArgs as { types: string[] }[]).flatMap((a) => a.types);
    expect(listed).toEqual(
      expect.arrayContaining(["invoice.payment_failed", "charge.dispute.closed"]),
    );
    expect(harness.listArgs.every((a) => (a as { types: string[] }).types.length <= 20)).toBe(true);
    expect(first).toMatchObject({
      accounts: 1,
      listed: 3,
      replayed: 2,
      failed: 0,
      accountErrors: 0,
    });
    expect(claims()).toEqual([
      { id: "evt_delivered", account: ACCOUNT_A },
      { id: "evt_missed_old", account: ACCOUNT_A },
      { id: "evt_missed_new", account: ACCOUNT_A },
    ]);

    const second = await sweepMissedStripeEvents({} as Env, NOW);
    expect(second).toMatchObject({ listed: 3, replayed: 0 });
    expect(claims()).toHaveLength(3);
  });

  it("replays an event Foxhound saw before any connection could take it", async () => {
    // Claimed with no account: it arrived while the Stripe account had no install in its mode.
    sqlite
      .prepare(
        "INSERT INTO webhook_events (id, stripe_event_id, event_type, received_at, account_id, processed, payload) VALUES (?, ?, ?, ?, NULL, 1, '{}')",
      )
      .run("we_2", "evt_unrouted", "customer.created", 1_000);
    harness.events = [event("evt_unrouted", 200), event("evt_delivered", 100)];

    const result = await sweepMissedStripeEvents({} as Env, NOW);

    expect(result).toMatchObject({ listed: 2, replayed: 1, failed: 0 });
    expect(claims()).toEqual([
      { id: "evt_delivered", account: ACCOUNT_A },
      { id: "evt_unrouted", account: ACCOUNT_A },
    ]);
  });

  it("stops at the run cap and leaves what it did not reach as it was", async () => {
    sqlite
      .prepare(
        "INSERT INTO webhook_events (id, stripe_event_id, event_type, received_at, account_id, processed, payload) VALUES (?, ?, ?, ?, NULL, 1, '{}')",
      )
      .run("we_2", "evt_newest", "customer.created", 1_000);
    harness.events = [
      event("evt_newest", 9_000),
      ...Array.from({ length: 200 }, (_, i) => event(`evt_${i}`, 200 - i)),
    ];

    const result = await sweepMissedStripeEvents({} as Env, NOW);

    expect(result).toMatchObject({ listed: 201, replayed: 200, truncated: true });
    // Newest first within a tier: the oldest is the one left for the next run, unclaimed.
    expect(claims().find((c) => c.id === "evt_newest")?.account).toBe(ACCOUNT_A);
    expect(claims().find((c) => c.id === "evt_199")).toBeUndefined();
  });

  it("reads the connection that waited longest first, so the run cap does not fall on the same one every day", async () => {
    addAccount(sqlite, { id: "acct_b" });
    addConnection(sqlite, { id: "conn_b", accountId: "acct_b", stripeUserId: "acct_stripe_y" });
    // Both connections list the same 250 unhandled events; one run replays 200 in all.
    harness.events = Array.from({ length: 250 }, (_, i) => event(`evt_${i}`, 250 - i));
    const handledFor = (account: string) => claims().filter((c) => c.account === account).length;

    await sweepMissedStripeEvents({} as Env, NOW);
    // The first connection took the whole cap (its one claim from the seed, and 200 more).
    expect([handledFor(ACCOUNT_A), handledFor("acct_b")]).toEqual([201, 0]);

    await sweepMissedStripeEvents({} as Env, new Date(NOW.getTime() + 86_400_000));
    // The next run starts with the one not read yet, which gets the whole cap in its turn.
    expect([handledFor(ACCOUNT_A), handledFor("acct_b")]).toEqual([201, 200]);
  });

  it("a connection Stripe cannot be read for goes to the back of the line too", async () => {
    harness.onList = () => {
      throw new Error("stripe down");
    };
    const out = await sweepMissedStripeEvents({} as Env, NOW);
    expect(out).toMatchObject({ accounts: 1, accountErrors: 1 });
    expect(
      sqlite.prepare("SELECT missed_events_swept_at AS at FROM stripe_connections").all(),
    ).toEqual([{ at: NOW.getTime() }]);
  });

  it("past the cap, keeps the failures and disputes and what settles them ahead of a busy account's other events", () => {
    const typed = (id: string, type: string, created: number, objectId: string) =>
      ({ id, type, created, data: { object: { id: objectId } } }) as unknown as Stripe.Event;
    const noise = Array.from({ length: 300 }, (_, i) =>
      typed(`evt_n${i}`, "customer.subscription.updated", 5_000 + i, `sub_${i}`),
    );
    const failure = typed("evt_fail", "invoice.payment_failed", 10, "in_1");
    const paidLater = typed("evt_paid", "invoice.payment_succeeded", 20, "in_1");
    const otherPaid = typed("evt_renewal", "invoice.payment_succeeded", 9_000, "in_2");
    const dispute = typed("evt_dp", "charge.dispute.created", 30, "dp_1");
    const events = [...noise, otherPaid, paidLater, failure, dispute];
    const { picked, more } = pickForReplay(events, 3);
    expect(picked.map((e) => e.id).sort()).toEqual(["evt_dp", "evt_fail", "evt_paid"]);
    // Only noise was left out, so the account's history is read; one failure short, it is not.
    expect(more).toBe(false);
    expect(pickForReplay(events, 2).more).toBe(true);
    // A refund's object is the charge; it names the failed payment it undoes, so it is not noise.
    const failedOnce = typed("evt_pi_fail", "payment_intent.payment_failed", 40, "pi_1");
    const refund = {
      ...typed("evt_refund", "charge.refunded", 50, "ch_1"),
      data: { object: { id: "ch_1", payment_intent: "pi_1" } },
    } as unknown as Stripe.Event;
    const cut = pickForReplay([...noise, failedOnce, refund], 1);
    expect(cut.picked.map((e) => e.id)).toEqual(["evt_pi_fail"]);
    expect(cut.more).toBe(true);
  });

  it("lists successful payments last and alone, and keeps only those that could settle a failed one-time payment", async () => {
    const paymentIntent = (
      id: string,
      type: string,
      amount: number,
      created: number,
      amount_received?: number,
    ) =>
      ({
        id,
        type: `payment_intent.${type}`,
        created,
        livemode: true,
        data: { object: { id: `pi_${id}`, amount, amount_received, currency: "usd" } },
      }) as unknown as Stripe.Event;
    // Newest first: the payment that settles the failure is listed before it would be in one mixed listing.
    harness.events = [
      // Captured in part: what it took, 2000, is what could settle the failure, not the 5000 it asked for.
      paymentIntent("evt_paid_part", "succeeded", 5000, 320, 2000),
      paymentIntent("evt_paid_other", "succeeded", 2500, 310),
      paymentIntent("evt_paid_owed", "succeeded", 2000, 300),
      paymentIntent("evt_failed", "payment_failed", 2000, 200),
    ];

    const result = await sweepMissedStripeEvents({} as Env, NOW);

    const listings = (harness.listArgs as { types: string[] }[]).map((a) => a.types);
    expect(listings[listings.length - 1]).toEqual(["payment_intent.succeeded"]);
    expect(listings.slice(0, -1).flat()).not.toContain("payment_intent.succeeded");
    expect(listings.flat()).toEqual(
      expect.arrayContaining(["payment_intent.payment_failed", "payment_intent.canceled"]),
    );
    // The 2500 payment matches nothing owed: not listed, not replayed.
    expect(result).toMatchObject({ listed: 3, replayed: 3 });

    // Another listing that is full does not crowd out the failure or the payment that settles it.
    harness.events = [
      ...Array.from({ length: 500 }, (_, i) => event(`evt_noise_${i}`, 9_000 - i)),
      ...harness.events,
    ];
    expect(await sweepMissedStripeEvents({} as Env, NOW)).toMatchObject({
      listed: 503,
      overLimit: 0,
    });
  });

  it("reads a newly linked account's last 30 days until there is no more, and records when it is done", async () => {
    const readAt = () =>
      sqlite.prepare("SELECT history_read_at FROM stripe_connections").pluck().get();
    const failures = Array.from(
      { length: 250 },
      (_, i) =>
        ({
          ...event(`evt_f${i}`, 1_000 + i),
          type: "radar.early_fraud_warning.created",
        }) as Stripe.Event,
    );
    harness.events = failures;
    expect(await readHistory({} as Env, STRIPE_X, true, NOW)).toBe("more");
    expect(readAt()).toBeNull();
    expect(await readHistory({} as Env, STRIPE_X, true, NOW)).toBe("done");
    expect(readAt()).toBe(NOW.getTime());
    expect(claims().filter((c) => c.id.startsWith("evt_f"))).toHaveLength(250);
  });

  it("reads again what failed to process, and is done even when an event never works", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const readAt = () =>
      sqlite.prepare("SELECT history_read_at FROM stripe_connections").pluck().get();
    const breakWrites = (id: string) =>
      sqlite.exec(
        `CREATE TRIGGER ${id} BEFORE INSERT ON webhook_events WHEN new.stripe_event_id = '${id}' BEGIN SELECT raise(abort, 'D1 is away'); END`,
      );
    harness.events = [event("evt_flaky", 200), event("evt_broken", 150), event("evt_fine", 100)];
    breakWrites("evt_flaky");
    breakWrites("evt_broken");
    // The database is back by the second read, for one of them.
    let failed = false;
    harness.onList = () => {
      if (failed) sqlite.exec("DROP TRIGGER IF EXISTS evt_flaky");
      failed = claims().some((c) => c.id === "evt_fine");
    };
    expect(await readHistory({} as Env, STRIPE_X, true, NOW)).toBe("done");
    expect(claims().map((c) => c.id)).toEqual(["evt_delivered", "evt_fine", "evt_flaky"]);
    expect(readAt()).toBe(NOW.getTime());
  });

  it("reads nothing twice, and says so when Stripe cannot be read", async () => {
    harness.events = [event("evt_before_link", 100)];

    await readHistory({} as Env, STRIPE_X, true, NOW);
    expect(harness.listArgs[0]).toMatchObject({
      created: { gte: Math.floor(NOW.getTime() / 1000) - 30 * 86_400 },
    });
    expect(claims().map((c) => c.id)).toContain("evt_before_link");

    // A repeat replays nothing; an unknown account, or a mode the connection is not in, reads nothing.
    const listed = harness.listArgs.length;
    await readHistory({} as Env, STRIPE_X, true, NOW);
    expect(claims().filter((c) => c.id === "evt_before_link")).toHaveLength(1);
    await readHistory({} as Env, "acct_unknown", true, NOW);
    await readHistory({} as Env, STRIPE_X, false, NOW);
    expect(harness.listArgs.length).toBe(listed * 2);

    // A connection that cannot be read is swallowed.
    sqlite.prepare("UPDATE stripe_connections SET stripe_access_token = NULL").run();
    await expect(readHistory({} as Env, STRIPE_X, true, NOW)).resolves.toBe("failed");
  });
});
