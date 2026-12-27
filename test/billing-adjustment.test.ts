import { eq } from "drizzle-orm";
import { RouterContextProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import type { Db } from "~/db";
import * as schema from "~/db/schema";
import { adminContext } from "~/lib/admin/context";
import { createAdjustment } from "~/lib/billing/adjustment";

import { createInMemoryDb, inMemoryMoneyWriter } from "./helpers/inmemory-db";
import { addAccount } from "./helpers/seed";

const adjustmentHarness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => adjustmentHarness.db,
}));

// An adjustment never touches Stripe: the ledger shape and idempotency are what matter. Driven through the
// real executor and SerialMoneyCommitter on in-memory sqlite, so "same token, one credit" is proven where it is enforced.
describe("createAdjustment idempotency (same token yields exactly one ledger credit)", () => {
  const baseCreate = (over: Record<string, unknown> = {}) => ({
    accountId: "acct_1",
    currency: "usd",
    amountCents: -500,
    description: "Goodwill credit",
    actorEmail: "ops@foxhoundapp.com",
    idempotencyToken: "tok-1",
    now: new Date("2026-07-20T12:00:00.000Z"),
    ...over,
  });

  /** A fresh env is a fresh money DO: an empty seen-set, as after DO storage loss. */
  function setup() {
    const { sqlite, db } = createInMemoryDb();
    adjustmentHarness.db = db;
    addAccount(sqlite);
    const env = () =>
      ({ MONEY_WRITER: inMemoryMoneyWriter(() => sqlite).binding }) as unknown as Env;
    return { db, env };
  }
  const adjustmentLines = (db: Db) =>
    db.select().from(schema.billingLineItems).where(eq(schema.billingLineItems.type, "adjustment"));

  it.each([
    ["the DO seen-set fast path", false],
    ["the billing_invoices unique index, when the seen-set is lost", true],
  ])("two calls with the SAME token yield exactly one credit (%s)", async (_name, lost) => {
    const { db, env } = setup();
    const first = env();

    const r1 = await createAdjustment(first, baseCreate());
    const r2 = await createAdjustment(lost ? env() : first, baseCreate());

    expect([r1.applied, r2.applied]).toEqual([true, false]);
    const lines = await adjustmentLines(db);
    expect(lines.map((l) => l.amountCents)).toEqual([-500]);
  });

  it("different tokens create two distinct credits (a deliberate second adjustment still works)", async () => {
    const { db, env } = setup();
    const e = env();

    await createAdjustment(e, baseCreate());
    await createAdjustment(e, baseCreate({ idempotencyToken: "tok-2", amountCents: -300 }));

    expect(await adjustmentLines(db)).toHaveLength(2);
  });
});

describe("the merchant page's adjustment form reads the amount in the chosen currency", () => {
  // The amount is parsed in the chosen currency (100 yen, not 10,000); a currency the merchant is not billed in is refused.
  async function post(currency: string, amount: string) {
    const made = createInMemoryDb();
    adjustmentHarness.db = made.db;
    addAccount(made.sqlite, { id: "acc_jp", currency: "jpy" });
    const c = new RouterContextProvider();
    c.set(cloudflareContext, {
      env: { MONEY_WRITER: inMemoryMoneyWriter(() => made.sqlite).binding } as unknown as Env,
      ctx: {} as ExecutionContext,
    });
    c.set(adminContext, { email: "admin@example.com" });
    const body = new FormData();
    for (const [k, v] of Object.entries({
      intent: "create-adjustment",
      direction: "correction",
      currency,
      amount,
      description: "Correction",
      idempotencyToken: "tok_1",
    }))
      body.append(k, v);
    const { action } = await import("~/routes/admin/merchants/detail");
    const result = (await (action as (a: unknown) => Promise<unknown>)({
      request: new Request("https://foxhoundapp.com/admin/merchants/acc_jp", {
        method: "POST",
        body,
      }),
      context: c,
      params: { id: "acc_jp" },
    })) as { data: { ok: boolean } };
    const lines = made.sqlite
      .prepare("SELECT currency, amount_cents AS amount FROM billing_line_items")
      .all();
    return { ok: result.data.ok, lines };
  }

  it("100 yen is 100 minor units", async () => {
    expect(await post("JPY", "100")).toEqual({
      ok: true,
      lines: [{ currency: "jpy", amount: 100 }],
    });
  });

  it("refuses a currency the merchant has no invoices or home currency in", async () => {
    expect(await post("eur", "5")).toEqual({ ok: false, lines: [] });
  });
});
