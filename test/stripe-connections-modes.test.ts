import { describe, expect, it } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";

// One connected Stripe account may have a live connection and a sandbox connection at once (0099 drops the live-only
// index 0020 made); two live ones, or two sandbox ones, still may not.

function seed() {
  const { sqlite } = createInMemoryDb();
  for (const id of ["a1", "a2", "a3"]) {
    sqlite.prepare("INSERT INTO accounts (id, name, created_at) VALUES (?, ?, 1000)").run(id, id);
  }
  const connect = (id: string, accountId: string, livemode: number) =>
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, kind, livemode, is_primary, connected_at, created_at) VALUES (?, ?, 'acct_x', 'app', ?, 1, 1000, 1000)",
      )
      .run(id, accountId, livemode);
  return connect;
}

describe("stripe_connections: one connection per Stripe account and mode", () => {
  it("lets a live and a sandbox connection hold the same Stripe account", () => {
    const connect = seed();
    connect("c_live", "a1", 1);
    expect(() => connect("c_sandbox", "a2", 0)).not.toThrow();
  });

  it("still refuses a second live connection, and a second sandbox one", () => {
    const connect = seed();
    connect("c_live", "a1", 1);
    connect("c_sandbox", "a2", 0);
    expect(() => connect("c_live_2", "a3", 1)).toThrow(/UNIQUE/);
    expect(() => connect("c_sandbox_2", "a3", 0)).toThrow(/UNIQUE/);
  });
});
