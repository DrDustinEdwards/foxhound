import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { stripeConnections } from "~/db";
import { cancelMerchant, disconnectConnection } from "~/lib/admin/merchant-cancel.server";
import {
  describeDeauthorizeRetry,
  retryFailedDeauthorizations,
  revokeDisconnectedGrants,
} from "~/lib/stripe/deauthorize-retry.server";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection } from "./helpers/seed";

// A Stripe grant whose revoke failed is queued on its connection row and retried until Stripe accepts; never revoked once the account is live again.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const ENV = {} as Env;
const SC_A = { id: "sc_a", stripeUserId: "acct_1Sample" };
const CREATED = new Date("2026-10-01T00:00:00Z");
const failing = async () => ({ ok: false, error: "stripe unavailable" });

let db: ReturnType<typeof createInMemoryDb>["db"];
let sqlite: ReturnType<typeof createInMemoryDb>["sqlite"];
beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  addAccount(sqlite, { id: "acct_a" });
  addAccount(sqlite, { id: "acct_b" });
  addConnection(sqlite, { ...SC_A, accountId: "acct_a" });
});

const pendingOf = async (id: string) =>
  (await db.select().from(stripeConnections).where(eq(stripeConnections.id, id)))[0]
    .deauthorizeFailedAt;

describe("the Stripe deauthorize retry", () => {
  it("queues a failed revoke, keeps it while Stripe fails, and clears it once Stripe accepts", async () => {
    const out = await disconnectConnection(ENV, "acct_a", SC_A, { deauthorize: failing });
    expect(out.deauthorizeError).toBe("stripe unavailable");
    expect(await pendingOf("sc_a")).not.toBeNull();

    const again = await retryFailedDeauthorizations(ENV, db, failing);
    expect(again.failed.map((f) => f.connectionId)).toEqual(["sc_a"]);
    expect(await pendingOf("sc_a")).not.toBeNull();

    const calls: string[] = [];
    const ok = await retryFailedDeauthorizations(ENV, db, async (_env, stripeUserId) => {
      calls.push(stripeUserId);
      return { ok: true };
    });
    expect(calls).toEqual(["acct_1Sample"]);
    expect(ok).toMatchObject({ revoked: 1, failed: [] });
    expect(await pendingOf("sc_a")).toBeNull();
  });

  it("never revokes a Stripe account that is live on a Foxhound account again", async () => {
    await disconnectConnection(ENV, "acct_a", SC_A, { deauthorize: failing });
    addConnection(sqlite, { id: "sc_b", accountId: "acct_b", stripeUserId: "acct_1Sample" });

    const calls: string[] = [];
    const result = await retryFailedDeauthorizations(ENV, db, async (_env, stripeUserId) => {
      calls.push(stripeUserId);
      return { ok: true };
    });
    expect(calls).toEqual([]);
    expect(result).toMatchObject({ revoked: 0, superseded: 1 });
    expect(await pendingOf("sc_a")).toBeNull();
  });

  it("revokes although a Stripe App install of the same Stripe account is live: the install does not use the grant", async () => {
    await disconnectConnection(ENV, "acct_a", SC_A, { deauthorize: failing });
    addConnection(sqlite, {
      id: "sc_app",
      accountId: "acct_b",
      stripeUserId: "acct_1Sample",
      kind: "app",
    });

    const calls: string[] = [];
    const result = await retryFailedDeauthorizations(ENV, db, async (_env, stripeUserId) => {
      calls.push(stripeUserId);
      return { ok: true };
    });
    expect(calls).toEqual(["acct_1Sample"]);
    expect(result).toMatchObject({ revoked: 1, superseded: 0 });
  });

  it("never calls the Connect revoke for a Stripe App install, and clears one that was queued", async () => {
    await db
      .update(stripeConnections)
      .set({ kind: "app", livemode: false })
      .where(eq(stripeConnections.id, "sc_a"));
    const calls: string[] = [];
    const refuse = async (_env: Env, stripeUserId: string) => {
      calls.push(stripeUserId);
      return { ok: false, error: "V2 Accounts cannot be disconnected via this endpoint." };
    };
    const out = await disconnectConnection(ENV, "acct_a", SC_A, { deauthorize: refuse });
    expect(out.deauthorizeError).toBeUndefined();
    expect(await pendingOf("sc_a")).toBeNull();

    // One stamped before installs were told apart from grants.
    await db
      .update(stripeConnections)
      .set({ deauthorizeFailedAt: CREATED })
      .where(eq(stripeConnections.id, "sc_a"));
    const result = await retryFailedDeauthorizations(ENV, db, refuse);
    expect(result).toMatchObject({ revoked: 0, appInstalls: 1, failed: [] });
    expect(describeDeauthorizeRetry(result)).toContain("1 app install(s) cleared");
    expect(await pendingOf("sc_a")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("clears an app install's sealed tokens on disconnect or cancel, and keeps a Connect token", async () => {
    const tokenOf = async (id: string) =>
      (await db.select().from(stripeConnections).where(eq(stripeConnections.id, id)))[0]
        .stripeAccessToken;
    const ok = async () => ({ ok: true });
    await db
      .update(stripeConnections)
      .set({ stripeAccessToken: "connect-token" })
      .where(eq(stripeConnections.id, "sc_a"));
    for (const id of ["sc_app", "sc_app_2"]) {
      addConnection(sqlite, {
        id,
        accountId: "acct_b",
        stripeUserId: `acct_${id}`,
        kind: "app",
        livemode: false,
        stripeAccessToken: "sealed",
        isPrimary: false,
      });
    }

    await disconnectConnection(ENV, "acct_a", SC_A, {
      deauthorize: ok,
    });
    expect(await tokenOf("sc_a")).toBe("connect-token");

    await disconnectConnection(
      ENV,
      "acct_b",
      { id: "sc_app", stripeUserId: "acct_sc_app" },
      {
        deauthorize: ok,
      },
    );
    expect(await tokenOf("sc_app")).toBeNull();
    expect(await tokenOf("sc_app_2")).toBe("sealed");

    await cancelMerchant(ENV, "acct_b", { deauthorize: ok });
    expect(await tokenOf("sc_app_2")).toBeNull();
  });

  it("reports a failed revoke whose retry stamp matched no row as not queued", async () => {
    const [failure] = await revokeDisconnectedGrants(
      ENV,
      [{ id: "sc_missing", stripeUserId: "acct_1Sample" }],
      CREATED,
      failing,
    );
    expect(failure).toMatchObject({ connectionId: "sc_missing", queued: false });
    expect(failure.error).toMatch(/not queued for retry/);
  });

  it("refuses another account's connection, or one already disconnected, before any revoke", async () => {
    const calls: string[] = [];
    const deauthorize = async (_env: Env, stripeUserId: string) => {
      calls.push(stripeUserId);
      return { ok: true };
    };
    const disconnect = (accountId: string) =>
      disconnectConnection(ENV, accountId, SC_A, { deauthorize });

    await expect(disconnect("acct_b")).rejects.toThrow();
    expect(calls).toEqual([]);
    expect((await db.select().from(stripeConnections))[0].disconnectedAt).toBeNull();

    await disconnect("acct_a");
    const [first] = await db.select().from(stripeConnections);
    await expect(disconnect("acct_a")).rejects.toThrow();
    await expect(disconnect("acct_b")).rejects.toThrow();
    expect(calls).toEqual(["acct_1Sample"]);
    expect((await db.select().from(stripeConnections))[0].disconnectedAt).toEqual(
      first.disconnectedAt,
    );
  });
});
