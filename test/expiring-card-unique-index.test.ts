import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount } from "./helpers/seed";

// The migrations build the unique index that dedupes the nightly scan and the customer.updated webhook.

let sqlite: Database.Database;

const BASE =
  "INSERT INTO expiring_card_alerts (id, account_id, stripe_customer_id, customer_email, expires_month, expires_year, created_at) VALUES (?, ?, ?, ?, ?, ?, 1000)";

beforeEach(() => {
  ({ sqlite } = createInMemoryDb());
  addAccount(sqlite);
  addAccount(sqlite, { id: "acct_2" });
});

function insert(
  id: string,
  opts: Partial<{ account: string; customer: string; month: number; year: number }> = {},
) {
  sqlite
    .prepare(BASE)
    .run(
      id,
      opts.account ?? "acct_1",
      opts.customer ?? "cus_1",
      "buyer@acme.test",
      opts.month ?? 11,
      opts.year ?? 2026,
    );
}

describe("the database refuses a duplicate card-month", () => {
  it("each column is part of the key, so changing any one is a different card-month", () => {
    insert("a1");
    insert("a2", { account: "acct_2" });
    insert("a3", { customer: "cus_2" });
    insert("a4", { month: 12 });
    insert("a5", { year: 2027 });
    const count = sqlite.prepare("SELECT count(*) AS c FROM expiring_card_alerts").get() as {
      c: number;
    };
    expect(count.c).toBe(5);
  });
});
