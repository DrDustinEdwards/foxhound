import { describe, expect, it } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection } from "./helpers/seed";

// One connected Stripe account may have a live connection and a sandbox connection at once (0099 drops the live-only
// index 0020 made); two live ones, or two sandbox ones, still may not.

function seed() {
  const { sqlite } = createInMemoryDb();
  for (const id of ["a1", "a2", "a3"]) addAccount(sqlite, { id });
  return (id: string, accountId: string, livemode: boolean) =>
    addConnection(sqlite, { id, accountId, stripeUserId: "acct_x", kind: "app", livemode });
}

describe("stripe_connections: one connection per Stripe account and mode", () => {
  it("lets a live and a sandbox connection hold one Stripe account, never two live or two sandbox", () => {
    const connect = seed();
    connect("c_live", "a1", true);
    connect("c_sandbox", "a2", false);
    expect(() => connect("c_live_2", "a3", true)).toThrow(/UNIQUE/);
    expect(() => connect("c_sandbox_2", "a3", false)).toThrow(/UNIQUE/);
  });
});
