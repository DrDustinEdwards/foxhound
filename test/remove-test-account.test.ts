import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb, inMemoryMoneyWriter } from "./helpers/inmemory-db";

// Removing one test account: only its owner, only an account a test install made (billing exempt, every Stripe
// connection a test-mode app install, never billed), and nothing of any other account changes.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { removeTestAccount, isRemovableTestAccount, removableTestAccountDetails } =
  await import("~/lib/auth/remove-test-account.server");
const { listMemberships } = await import("~/lib/auth/account");

const NOW = new Date(1_800_000_000_000);
let sqlite: Database.Database;
// A fresh money writer for each test, since a writer remembers the idempotency keys it has committed.
let writer: ReturnType<typeof inMemoryMoneyWriter>;
let env: Env;

function seedAccount(
  id: string,
  opts: { exempt: boolean; connections: Array<{ livemode: boolean; kind: "app" | "oauth" }> },
) {
  sqlite
    .prepare("INSERT INTO accounts (id, name, created_at, billing_exempt) VALUES (?, ?, 0, ?)")
    .run(id, `${id} name`, opts.exempt ? 1 : 0);
  opts.connections.forEach((c, i) =>
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, stripe_access_token, is_primary, connected_at, created_at) VALUES (?, ?, ?, ?, ?, 'sealed', 1, 0, 0)",
      )
      .run(`c_${id}_${i}`, id, `acct_stripe_${id}_${i}`, c.kind, c.livemode ? 1 : 0),
  );
  sqlite
    .prepare(
      "INSERT INTO failed_payments (id, account_id, stripe_event_id, stripe_invoice_id, stripe_customer_id, customer_email, amount_cents, currency, decline_category, status, detected_at) VALUES (?, ?, ?, 'in_1', 'cus_1', ?, 1000, 'usd', 'soft', 'pending', 0)",
    )
    .run(`fp_${id}`, id, `evt_${id}`, `customer@${id}.test`);
}

function member(accountId: string, userId: string, role: "owner" | "member") {
  sqlite
    .prepare(
      "INSERT INTO account_members (id, account_id, user_id, role, status, created_at) VALUES (?, ?, ?, ?, 'active', 0)",
    )
    .run(`m_${accountId}_${userId}`, accountId, userId, role);
}

/** Every row that belongs to an account other than `except`, across the tables these accounts have rows in. */
function rowsOutside(except: string) {
  return Object.fromEntries(
    ["accounts", "stripe_connections", "account_members", "failed_payments"].map((table) => [
      table,
      sqlite
        .prepare(
          `SELECT * FROM ${table} WHERE ${table === "accounts" ? "id" : "account_id"} != ? ORDER BY rowid`,
        )
        .all(except),
    ]),
  );
}

const audit = () =>
  sqlite.prepare("SELECT actor_email, action, target_user_id, metadata FROM admin_audit_log").all();

beforeEach(() => {
  ({ sqlite, db: harness.db } = createInMemoryDb() as { sqlite: Database.Database; db: unknown });
  sqlite.pragma("foreign_keys = ON");
  writer = inMemoryMoneyWriter(() => sqlite);
  env = { MONEY_WRITER: writer.binding } as unknown as Env;
  seedAccount("test_a", { exempt: true, connections: [{ livemode: false, kind: "app" }] });
  seedAccount("live_a", { exempt: false, connections: [{ livemode: true, kind: "app" }] });
  // Billing exempt by an admin, but live: never a test account.
  seedAccount("exempt_live", { exempt: true, connections: [{ livemode: true, kind: "oauth" }] });
  // A test account that once also held a live connection.
  seedAccount("mixed", {
    exempt: true,
    connections: [
      { livemode: false, kind: "app" },
      { livemode: true, kind: "app" },
    ],
  });
  seedAccount("test_b", { exempt: true, connections: [{ livemode: false, kind: "app" }] });
  for (const id of ["test_a", "live_a", "exempt_live", "mixed"]) member(id, "user_1", "owner");
  member("test_a", "user_2", "member");
  member("test_b", "user_3", "owner");
});

const remove = (userId: string, accountId: string) =>
  removeTestAccount(env, { userId, email: `${userId}@example.test`, accountId, now: NOW });

describe("removing a test account", () => {
  it("the owner removes their test account: its data is scrubbed, its members and switcher entry are gone, one audit row", async () => {
    const appUser = sqlite.prepare(
      "INSERT INTO stripe_app_users (id, account_id, stripe_user_id, stripe_account_id, livemode, user_id, created_at) VALUES (?, ?, ?, ?, 0, 'user_1', 0)",
    );
    appUser.run("au_test_a", "test_a", "usr_a", "acct_stripe_test_a_0");
    appUser.run("au_test_b", "test_b", "usr_b", "acct_stripe_test_b_0");
    const before = rowsOutside("test_a");
    expect(await remove("user_1", "test_a")).toEqual({ status: "removed" });
    // The Stripe App sign-ins linked to the removed account go; another account's stay.
    expect(sqlite.prepare("SELECT id FROM stripe_app_users ORDER BY id").all()).toEqual([
      { id: "au_test_b" },
    ]);

    expect(
      (await listMemberships(harness.db as never, "user_1")).map((m) => m.accountId).sort(),
    ).toEqual(["exempt_live", "live_a", "mixed"]);
    expect(await listMemberships(harness.db as never, "user_2")).toEqual([]);
    expect(
      sqlite.prepare("SELECT * FROM failed_payments WHERE account_id = 'test_a'").all(),
    ).toEqual([]);
    expect(
      sqlite
        .prepare(
          "SELECT stripe_access_token AS token, disconnected_at IS NOT NULL AS gone FROM stripe_connections WHERE account_id = 'test_a'",
        )
        .all(),
    ).toEqual([{ token: null, gone: 1 }]);
    expect(rowsOutside("test_a")).toEqual(before);
    expect(audit()).toEqual([
      {
        actor_email: "user_1@example.test",
        action: "user_removed_test_account",
        target_user_id: "user_1",
        metadata: JSON.stringify({ account_id: "test_a" }),
      },
    ]);
    expect(sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it.each([
    ["a live account", "user_1", "live_a", "not_test"],
    ["a billing-exempt live account", "user_1", "exempt_live", "not_test"],
    ["an account that ever held a live connection", "user_1", "mixed", "not_test"],
    ["a test account they are only a member of", "user_2", "test_a", "not_owner"],
    ["another person's test account", "user_1", "test_b", "not_owner"],
  ])("refuses %s and writes nothing", async (_name, userId, accountId, status) => {
    const before = rowsOutside("none");
    expect(await remove(userId, accountId)).toEqual({ status });
    expect(rowsOutside("none")).toEqual(before);
    expect(audit()).toEqual([]);
  });

  it("refuses a test account Foxhound has billed", async () => {
    sqlite
      .prepare(
        "INSERT INTO billing_invoices (id, account_id, currency, period_start, period_end, status, idempotency_key, created_at) VALUES ('inv_1', 'test_a', 'usd', 0, 1, 'paid', 'inv_key', 0)",
      )
      .run();
    expect(await isRemovableTestAccount(harness.db as never, "test_a")).toBe(false);
    expect(await remove("user_1", "test_a")).toEqual({ status: "not_test" });
  });

  it("refuses at commit when the account stopped qualifying after the check, and writes nothing", async () => {
    const before = rowsOutside("none");
    const racing = {
      MONEY_WRITER: {
        ...writer.binding,
        get: (partition: string) => {
          // A live install lands on the account between the check and the write.
          sqlite
            .prepare(
              "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, stripe_access_token, is_primary, connected_at, created_at) VALUES ('c_late', 'test_a', 'acct_late', 'app', 1, 'sealed', 0, 0, 0)",
            )
            .run();
          return writer.binding.get(partition);
        },
      },
    } as unknown as Env;
    const result = await removeTestAccount(racing, {
      userId: "user_1",
      email: "user_1@example.test",
      accountId: "test_a",
      now: NOW,
    });
    expect(result).toEqual({ status: "not_test" });
    sqlite.prepare("DELETE FROM stripe_connections WHERE id = 'c_late'").run();
    expect(rowsOutside("none")).toEqual(before);
    expect(audit()).toEqual([]);
  });

  it("answers a second submit of the same removal as already done", async () => {
    expect(await remove("user_1", "test_a")).toEqual({ status: "removed" });
    expect(await remove("user_1", "test_a")).toEqual({ status: "already_removed" });
    expect(await remove("user_2", "test_a")).toEqual({ status: "not_owner" });
  });

  it("names a removable account by its Stripe account and whether it is connected, and nothing for any other", async () => {
    expect(await removableTestAccountDetails(harness.db as never, "test_a")).toEqual({
      stripeAccountId: "acct_stripe_test_a_0",
      connected: true,
      createdAt: new Date(0),
    });
    expect(await removableTestAccountDetails(harness.db as never, "live_a")).toBeNull();
  });
});
