import { expect, it } from "vitest";

import { accounts, emailOptOuts, emailSuppressions } from "~/db/schema";
import { buildSuppressionInsert } from "~/lib/email/events";
import { addressBlocked } from "~/lib/email/suppression";

import { createInMemoryDb } from "./helpers/inmemory-db";

const NOW = new Date("2026-12-01T00:00:00Z");

it("finds an account's blocked address through the indexes, whatever its case in settings", async () => {
  const { sqlite, db } = createInMemoryDb();
  for (const id of ["bounced", "opted_out", "free"]) {
    await db
      .insert(accounts)
      .values({ id, name: id, createdAt: NOW, notificationEmail: `Owner@${id}.Test` });
  }
  await buildSuppressionInsert(db, {
    email: "OWNER@bounced.test",
    token: "t",
    reason: "hard_bounce",
    accountId: null,
    now: NOW,
  });
  await db
    .insert(emailOptOuts)
    .values({ accountId: "opted_out", email: "owner@opted_out.test", optedOutAt: NOW });
  expect((await db.select({ email: emailSuppressions.email }).from(emailSuppressions))[0]).toEqual({
    email: "owner@bounced.test",
  });

  const blocked = db
    .select({ id: accounts.id })
    .from(accounts)
    .where(addressBlocked(db, accounts.notificationEmail, accounts.id));
  expect((await blocked).map((r) => r.id).sort()).toEqual(["bounced", "opted_out"]);

  const { sql, params } = blocked.toSQL();
  const plan = JSON.stringify(sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params));
  expect(plan).toContain("email_suppressions_email_uq (email=?)");
  expect(plan).toContain("email_opt_outs_email_account_uq (email=?");
});
