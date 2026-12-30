import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import * as schema from "~/db/schema";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount } from "./helpers/seed";

// Migration 0101: triggers, because SQLite cannot add a CHECK to an existing table without a rebuild and
// the expand-only policy forbids one. They state what the schema comments on billing_line_items promise.

const at = new Date("2026-07-01T00:00:00.000Z");

async function seeded() {
  const harness = createInMemoryDb();
  const { db, sqlite } = harness;
  // Foreign keys are off in the harness, so the evidence ids need no parent rows; what is under test is the shape.
  sqlite.pragma("foreign_keys = OFF");
  addAccount(sqlite);
  await db.insert(schema.billingInvoices).values({
    id: "inv_1",
    accountId: "acct_1",
    currency: "usd",
    periodStart: at,
    periodEnd: at,
    status: "draft",
    totalCents: 0,
    idempotencyKey: "shape:inv_1",
    createdAt: at,
  });
  return db;
}

type Line = typeof schema.billingLineItems.$inferInsert;
const line = (over: Partial<Line>): Line => ({
  id: crypto.randomUUID(),
  invoiceId: "inv_1",
  accountId: "acct_1",
  type: "recovery_fee",
  currency: "usd",
  amountCents: 100,
  recoveredPaymentId: "rp_1",
  createdAt: at,
  ...over,
});

describe("billing_line_items shape (migration 0101, real sqlite)", () => {
  it("accepts a well-formed line of every type", async () => {
    const db = await seeded();
    await db.insert(schema.billingLineItems).values([
      line({ type: "recovery_fee", recoveredPaymentId: "rp_1" }),
      line({ type: "dispute_fee", recoveredPaymentId: null, disputeId: "d_1" }),
      line({
        id: "li_credit",
        type: "credit",
        recoveredPaymentId: "rp_1",
        amountCents: -40,
        creditsLineItemId: "li_fee",
        stripeCreditNoteId: "cn_1",
      }),
      line({
        type: "adjustment",
        recoveredPaymentId: null,
        amountCents: -500,
        adminAuditLogId: "audit_1",
      }),
    ]);
    const rows = await db.select().from(schema.billingLineItems);
    expect(rows.map((r) => r.type).sort()).toEqual([
      "adjustment",
      "credit",
      "dispute_fee",
      "recovery_fee",
    ]);
  });

  const bad: [string, Partial<Line>][] = [
    ["a recovery fee with no recovery", { recoveredPaymentId: null }],
    ["a recovery fee that also names a dispute", { disputeId: "d_1" }],
    ["a dispute fee with no dispute", { type: "dispute_fee", recoveredPaymentId: null }],
    ["a dispute fee that also names a recovery", { type: "dispute_fee", disputeId: "d_1" }],
    ["a negative recovery fee", { amountCents: -1 }],
    [
      "a positive credit",
      { type: "credit", amountCents: 1, creditsLineItemId: "li_fee", stripeCreditNoteId: "cn_1" },
    ],
    [
      "a credit with no credit note",
      { type: "credit", amountCents: -1, creditsLineItemId: "li_fee" },
    ],
    ["a negative refunded_cents", { refundedCents: -1 }],
    [
      "refunded_cents on a dispute fee",
      { type: "dispute_fee", recoveredPaymentId: null, disputeId: "d_1", refundedCents: 5 },
    ],
  ];

  it.each(bad)("rejects %s on insert", async (_name, over) => {
    const db = await seeded();
    await expect(db.insert(schema.billingLineItems).values(line(over))).rejects.toThrow(
      /breaks its type's shape/,
    );
  });

  it("rejects an adjustment line with no admin_audit_log_id (table CHECK)", async () => {
    const db = await seeded();
    const unaudited = line({ type: "adjustment", recoveredPaymentId: null, amountCents: -500 });
    await expect(db.insert(schema.billingLineItems).values(unaudited)).rejects.toThrow(
      /constraint/i,
    );
  });

  it("rejects the same breaks on update", async () => {
    const db = await seeded();
    await db.insert(schema.billingLineItems).values(line({ id: "li_ok" }));
    const update = (set: Partial<Line>) =>
      db.update(schema.billingLineItems).set(set).where(eq(schema.billingLineItems.id, "li_ok"));
    await expect(update({ amountCents: -5 })).rejects.toThrow(/breaks its type's shape/);
    await expect(update({ recoveredPaymentId: null })).rejects.toThrow(/breaks its type's shape/);
    await expect(update({ refundedCents: -1 })).rejects.toThrow(/breaks its type's shape/);
    // The legitimate refund settle still goes through.
    await update({ refundedCents: 40 });
  });
});

describe("a line belongs to its invoice (migration 0123, real sqlite)", () => {
  it.each([
    ["another account's", { accountId: "acct_other" }],
    ["another currency's", { currency: "eur" }],
  ])("refuses a line put on %s invoice", async (_name, over) => {
    const db = await seeded();
    await expect(db.insert(schema.billingLineItems).values(line(over))).rejects.toThrow(
      /not in its invoice's account and currency/,
    );
    expect(await db.select().from(schema.billingLineItems)).toHaveLength(0);
  });

  it("lets a line through when its invoice is not there yet, as a restore loads tables", async () => {
    const db = await seeded();
    await db.insert(schema.billingLineItems).values(line({ invoiceId: "inv_later" }));
    expect(await db.select().from(schema.billingLineItems)).toHaveLength(1);
  });
});
