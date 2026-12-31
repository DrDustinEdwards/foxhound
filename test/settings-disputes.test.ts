import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { addAccount, addFailedPayment } from "./helpers/seed";
import { commitBatch, createInMemoryDb } from "./helpers/inmemory-db";

// Dispute settings: the writer (with who opted in to auto-submit) and the disputes switch.

const harness = vi.hoisted(() => ({ db: null as unknown, moneyWrites: [] as unknown[] }));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

// Dispute intake's money write, recorded and run here rather than sent to the Durable Object.
vi.mock("~/lib/money/execute", () => ({
  executeMoneyWrite: async (_env: unknown, write: { build: (db: unknown) => unknown[] }) => {
    const batch = write.build(harness.db);
    harness.moneyWrites.push(batch);
    return commitBatch(sqlite, batch);
  },
}));

const credited = vi.hoisted(() => [] as unknown[]);
vi.mock("~/lib/billing/credit-note", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/billing/credit-note")>()),
  issueCreditNoteForEvidence: async (_env: unknown, evidence: unknown) =>
    void credited.push(evidence),
}));

const { applyDisputeSettings, applyDisputesEnabled, DISPUTE_PRODUCT_DESCRIPTION_ERROR } =
  await import("~/lib/settings/apply.server");
const { readDisputeSettings, readDisputesEnabled } = await import("~/lib/disputes/queries.server");
const { handleStampDispute } = await import("~/lib/webhooks/dispute-handlers");
const { importDisputeFromStripe } = await import("~/lib/disputes/manual-import.server");

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];

beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  harness.moneyWrites = [];
  addAccount(sqlite, { id: "a1" });
  addAccount(sqlite, { id: "a2" });
});

const ACTOR = { userId: "u1", email: "owner@a1.test", now: new Date(5000) };

function optIn(id: string) {
  return sqlite
    .prepare(
      "SELECT dispute_auto_submit_by_user_id AS u, dispute_auto_submit_by_email AS e, dispute_auto_submit_at AS t FROM accounts WHERE id = ?",
    )
    .get(id);
}

function columns(id: string) {
  return sqlite
    .prepare(
      "SELECT dispute_product_description AS d, dispute_ships_physical AS s, dispute_auto_submit AS a FROM accounts WHERE id = ?",
    )
    .get(id) as { d: string | null; s: number | null; a: number | null };
}

describe("dispute settings: the writer", () => {
  it("writes the description and the toggles, and records who opted in to auto-submit", async () => {
    const result = await applyDisputeSettings(
      db,
      "a1",
      { productDescription: "  Handmade candles  ", shipsPhysical: true, autoSubmit: true },
      ACTOR,
    );
    expect(result.ok).toBe(true);
    expect(columns("a1")).toEqual({ d: "Handmade candles", s: 1, a: 1 });
    expect(optIn("a1")).toEqual({ u: "u1", e: "owner@a1.test", t: 5000 });
    expect(columns("a2")).toEqual({ d: null, s: null, a: null });

    // A later save keeps the original opt-in; turning it off clears it.
    await applyDisputeSettings(
      db,
      "a1",
      { productDescription: "", shipsPhysical: true, autoSubmit: true },
      {
        userId: "u2",
        email: "other@a1.test",
        now: new Date(9000),
      },
    );
    expect(optIn("a1")).toEqual({ u: "u1", e: "owner@a1.test", t: 5000 });
    await applyDisputeSettings(
      db,
      "a1",
      { productDescription: "", shipsPhysical: true, autoSubmit: false },
      ACTOR,
    );
    expect(columns("a1")).toMatchObject({ a: 0 });
    expect(optIn("a1")).toEqual({ u: null, e: null, t: null });
  });

  it("two saves at once that turn auto-submit off and on again still record an approver", async () => {
    await applyDisputeSettings(
      db,
      "a1",
      { productDescription: "x", shipsPhysical: false, autoSubmit: true },
      ACTOR,
    );
    const batch = db.batch.bind(db);
    // An opt-out lands between this save's read and its write.
    vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      sqlite.exec(
        "UPDATE accounts SET dispute_auto_submit = 0, dispute_auto_submit_by_user_id = NULL, dispute_auto_submit_by_email = NULL, dispute_auto_submit_at = NULL WHERE id = 'a1'",
      );
      return batch(statements);
    });
    await applyDisputeSettings(
      db,
      "a1",
      { productDescription: "x", shipsPhysical: false, autoSubmit: true },
      ACTOR,
    );
    expect(optIn("a1")).toEqual({ u: "u1", e: ACTOR.email, t: 5000 });
  });

  it("a member's save, which names no auto-submit, leaves it and its approver as they are", async () => {
    await applyDisputeSettings(
      db,
      "a1",
      { productDescription: "", shipsPhysical: false, autoSubmit: true },
      ACTOR,
    );
    const result = await applyDisputeSettings(
      db,
      "a1",
      { productDescription: "Candles", shipsPhysical: true },
      { userId: "u2", email: "member@a1.test", now: new Date(9000) },
    );
    expect(result).toMatchObject({ ok: true, state: { autoSubmit: true } });
    expect(columns("a1")).toEqual({ d: "Candles", s: 1, a: 1 });
    expect(optIn("a1")).toEqual({ u: "u1", e: "owner@a1.test", t: 5000 });
  });

  it("a description past Stripe's evidence limit is refused and nothing is written", async () => {
    const result = await applyDisputeSettings(
      db,
      "a1",
      { productDescription: "x".repeat(20_001), shipsPhysical: true, autoSubmit: true },
      ACTOR,
    );
    expect(result).toEqual({ ok: false, error: DISPUTE_PRODUCT_DESCRIPTION_ERROR });
    expect(columns("a1")).toEqual({ d: null, s: null, a: null });
  });
});

describe("the disputes switch: off means intake creates no dispute", () => {
  it("off: the webhook commits only its claim and the import writes nothing", async () => {
    await applyDisputesEnabled(db, "a1", { enabled: false });
    expect(await readDisputeSettings(db, "a1")).toMatchObject({ enabled: false });
    expect((await readDisputeSettings(db, "a2")).enabled).toBe(true);

    const claim = {
      stripeEventId: "evt_1",
      eventType: "charge.dispute.created",
      accountId: "a1",
      receivedAt: new Date(1000),
      payload: {},
    };
    const outcome = await handleStampDispute(
      {
        env: {} as Env,
        accountId: "a1",
        connectionId: "c1",
        claim,
        idempotencyKey: "evt_1",
      } as never,
      { kind: "stamp_dispute", stripeDisputeId: "dp_1", chargeId: "ch_1" } as never,
    );
    expect(outcome).toEqual({ status: "ignored", reason: "disputes_disabled" });
    expect(harness.moneyWrites).toEqual([[expect.anything()]]); // the claim, and no dispute row

    expect(await importDisputeFromStripe({} as Env, "a1", "dp_1", new Date())).toEqual({
      status: "disputes_disabled",
    });
  });

  it("a switch that cannot be read fails the event, so Stripe sends it again", async () => {
    sqlite.exec("ALTER TABLE accounts RENAME COLUMN disputes_enabled TO unreadable");
    await expect(readDisputesEnabled(db, "a1")).rejects.toThrow();
  });

  it("off: a chargeback on a recovered payment still marks it disputed, so its fee stops", async () => {
    await applyDisputesEnabled(db, "a1", { enabled: false });
    addFailedPayment(sqlite, {
      id: "fp_1",
      accountId: "a1",
      kind: "payment",
      stripeInvoiceId: "pi_1",
      status: "recovered",
    });
    sqlite
      .prepare(
        "INSERT INTO recovered_payments (id, account_id, failed_payment_id, recovered_at, amount_cents, currency, recovery_method, attribution_kind) VALUES ('rp_1', 'a1', 'fp_1', 1, 5000, 'usd', 'retry', 'foxhound_retry')",
      )
      .run();
    const outcome = await handleStampDispute(
      {
        env: {} as Env,
        accountId: "a1",
        connectionId: "c1",
        claim: {
          stripeEventId: "evt_2",
          eventType: "charge.dispute.created",
          accountId: "a1",
          receivedAt: new Date(1000),
          payload: {},
        },
        idempotencyKey: "evt_2",
      } as never,
      {
        kind: "stamp_dispute",
        stripeDisputeId: "dp_2",
        chargeId: "ch_2",
        paymentIntentId: "pi_1",
        createdAt: new Date(2000),
      } as never,
    );
    expect(outcome).toEqual({ status: "ignored", reason: "disputes_disabled" });
    expect(
      sqlite.prepare("SELECT disputed_at AS d FROM recovered_payments WHERE id = 'rp_1'").get(),
    ).toEqual({ d: 2000 });
    expect(sqlite.prepare("SELECT count(*) AS n FROM disputes").get()).toEqual({ n: 0 });
    expect(credited).toEqual([{ recoveredPaymentId: "rp_1" }]);
  });
});
