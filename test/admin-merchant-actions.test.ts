import { RouterContextProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import { adminContext } from "~/lib/admin/context";
import { cancelMerchant } from "~/lib/admin/merchant-cancel.server";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection } from "./helpers/seed";

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

describe("cancelMerchant orchestration", () => {
  it("a deauthorize failure never rolls back or throws: the merchant stays canceled locally, the failure is surfaced", async () => {
    // The connections are the rows the retry stamp lands on.
    const { sqlite, db } = createInMemoryDb();
    harness.db = db;
    addAccount(sqlite, { id: "acc_1" });
    for (const n of [1, 2])
      addConnection(sqlite, {
        id: `conn_${n}`,
        accountId: "acc_1",
        stripeUserId: `acct_${n}`,
        disconnectedAt: new Date(2000),
      });
    const result = await cancelMerchant({} as Env, "acc_1", {
      cancelLocal: async () => [
        { id: "conn_1", stripeUserId: "acct_1" },
        { id: "conn_2", stripeUserId: "acct_2" },
      ],
      deauthorize: async (_env, stripeUserId) =>
        stripeUserId === "acct_2" ? { ok: false, error: "stripe unavailable" } : { ok: true },
    });

    expect(result.connectionsDisconnected).toBe(2);
    expect(result.deauthorizeErrors).toEqual([
      { connectionId: "conn_2", stripeUserId: "acct_2", error: "stripe unavailable", queued: true },
    ]);
  });
});

describe("cancelMerchant against the real schema", () => {
  it("an unknown account id fails and disconnects nothing (zero-row UPDATE is not a cancel)", async () => {
    const { sqlite, db } = createInMemoryDb();
    harness.db = db;
    addAccount(sqlite, { id: "acc_real" });
    addConnection(sqlite, { accountId: "acc_real" });
    // A stale id whose read still finds the live connection (as a race would).
    sqlite.prepare("PRAGMA foreign_keys = OFF").run();
    sqlite.prepare("UPDATE stripe_connections SET account_id = 'acc_gone'").run();
    const deauthorize = vi.fn(async () => ({ ok: true }));

    await expect(cancelMerchant({} as Env, "acc_gone", { deauthorize })).rejects.toThrow(
      /no account/,
    );

    const row = sqlite.prepare("SELECT disconnected_at AS d FROM stripe_connections").get() as {
      d: number | null;
    };
    expect(row.d).toBeNull();
    expect(deauthorize).not.toHaveBeenCalled();
  });
});

describe("cancelMerchant disconnects by account", () => {
  it("every connection of the account, and no other account's", async () => {
    const { sqlite, db } = createInMemoryDb();
    harness.db = db;
    for (const id of ["acc_real", "acc_other"]) addAccount(sqlite, { id });
    addConnection(sqlite, { accountId: "acc_real", id: "c1", stripeUserId: "acct_1" });
    addConnection(sqlite, {
      accountId: "acc_real",
      id: "c2",
      stripeUserId: "acct_2",
      livemode: false,
      isPrimary: false,
    });
    addConnection(sqlite, { accountId: "acc_other", id: "c3", stripeUserId: "acct_3" });
    const deauthorize = vi.fn(async () => ({ ok: true }));

    const result = await cancelMerchant({} as Env, "acc_real", { deauthorize });

    expect(result.connectionsDisconnected).toBe(2);
    // Stripe is told about exactly the rows the batch disconnected.
    expect(deauthorize.mock.calls.map((call) => (call as unknown[])[1]).sort()).toEqual([
      "acct_1",
      "acct_2",
    ]);
    expect(
      sqlite
        .prepare("SELECT id FROM stripe_connections WHERE disconnected_at IS NULL")
        .pluck()
        .all(),
    ).toEqual(["c3"]);
  });
});

describe("the merchant page's pause and exempt toggles", () => {
  async function post(fields: Record<string, string>, pauseReason = "manual") {
    const { sqlite, db } = createInMemoryDb();
    harness.db = db;
    addAccount(sqlite, {
      id: "acc_1",
      billingExempt: true,
      processingPaused: true,
      pauseReason,
    });
    const c = new RouterContextProvider();
    c.set(cloudflareContext, { env: {} as Env, ctx: {} as ExecutionContext });
    c.set(adminContext, { email: "admin@example.com" });
    const body = new FormData();
    for (const [k, v] of Object.entries(fields)) body.append(k, v);
    const { action } = await import("~/routes/admin/merchants/detail");
    const result = (await (action as (a: unknown) => Promise<unknown>)({
      request: new Request("https://foxhoundapp.com/admin/merchants/acc_1", {
        method: "POST",
        body,
      }),
      context: c,
      params: { id: "acc_1" },
    })) as { data: { ok: boolean } };
    const audit = sqlite.prepare("SELECT action FROM admin_audit_log").all();
    held = sqlite.prepare("SELECT processing_paused, pause_reason FROM accounts").get();
    return { ok: result.data.ok, audit };
  }
  let held: unknown;

  it.each([
    ["toggle-billing-exempt", "nextExempt"],
    ["toggle-processing-paused", "nextPaused"],
  ])("%s to the value the flag already holds writes no audit row", async (intent, field) => {
    expect(await post({ intent, [field]: "true" })).toEqual({ ok: true, audit: [] });
  });

  it.each([
    ["toggle-billing-exempt", "nextExempt"],
    ["toggle-processing-paused", "nextPaused"],
  ])("%s with no value changes nothing", async (intent, field) => {
    expect(await post({ intent, [field]: "" })).toEqual({ ok: false, audit: [] });
  });

  it("keeps a braked merchant paused as a person's pause in one write, and leaves a person's pause alone", async () => {
    expect(await post({ intent: "hold-after-release" }, "brake")).toEqual({
      ok: true,
      audit: [{ action: "merchant.processing.pause" }],
    });
    expect(held).toEqual({ processing_paused: 1, pause_reason: "manual" });
    expect(await post({ intent: "hold-after-release" })).toEqual({ ok: true, audit: [] });
  });

  it("a real change writes its audit row", async () => {
    expect(await post({ intent: "toggle-processing-paused", nextPaused: "false" })).toEqual({
      ok: true,
      audit: [{ action: "merchant.processing.resume" }],
    });
  });
});
