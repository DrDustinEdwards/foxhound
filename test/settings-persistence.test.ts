import { describe, expect, it } from "vitest";

import {
  buildBrandVoiceUpdate,
  buildCategoryVoicesUpdate,
  buildSenderSettingsUpdate,
  buildVoiceSamplesUpdate,
} from "~/lib/settings/persist.server";

import { createInMemoryDb } from "./helpers/inmemory-db";

// connectionId arrives from a client-POSTed field, so each builder pins account_id in the WHERE:
// a connection id that belongs to another merchant must match zero rows and change nothing.
const builders = {
  brandVoice: (db: ReturnType<typeof createInMemoryDb>["db"]) =>
    buildBrandVoiceUpdate(db, "acc_1", "conn_2", "Attacker voice"),
  voiceSamples: (db: ReturnType<typeof createInMemoryDb>["db"]) =>
    buildVoiceSamplesUpdate(db, "acc_1", "conn_2", '["attacker"]'),
  sender: (db: ReturnType<typeof createInMemoryDb>["db"]) =>
    buildSenderSettingsUpdate(db, "acc_1", "conn_2", {
      senderName: "Attacker",
      replyToEmail: "x@y.test",
    }),
  categoryVoices: (db: ReturnType<typeof createInMemoryDb>["db"]) =>
    buildCategoryVoicesUpdate(db, "acc_1", "conn_2", {
      soft: "a",
      expired: "b",
      network: "c",
      fraud: "d",
    }),
};

function seed() {
  const { sqlite, db } = createInMemoryDb();
  for (const n of [1, 2]) {
    sqlite
      .prepare("INSERT INTO accounts (id, name, created_at) VALUES (?, ?, 1000)")
      .run(`acc_${n}`, `Acct ${n}`);
    sqlite
      .prepare(
        "INSERT INTO stripe_connections (id, account_id, stripe_user_id, is_primary, connected_at, created_at, sender_name, brand_voice) VALUES (?, ?, ?, 1, 1000, 1000, 'Original', 'Original voice')",
      )
      .run(`conn_${n}`, `acc_${n}`, `acct_s_${n}`);
  }
  return { sqlite, db };
}

describe("settings writes keyed by a client-posted connection id", () => {
  it.each(Object.keys(builders) as (keyof typeof builders)[])(
    "%s: another merchant's connection id changes nothing",
    async (name) => {
      const { sqlite, db } = seed();
      const before = sqlite.prepare("SELECT * FROM stripe_connections ORDER BY id").all();
      await builders[name](db);
      expect(sqlite.prepare("SELECT * FROM stripe_connections ORDER BY id").all()).toEqual(before);
    },
  );

  it("brandVoice: the account's own connection id does write", async () => {
    const { sqlite, db } = seed();
    await buildBrandVoiceUpdate(db, "acc_1", "conn_1", "Warm and direct");
    expect(
      sqlite.prepare("SELECT brand_voice AS v FROM stripe_connections WHERE id = 'conn_1'").get(),
    ).toEqual({ v: "Warm and direct" });
  });
});
