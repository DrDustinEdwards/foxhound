import { describe, expect, it, vi } from "vitest";

import { stripeConnections, accounts, integrations } from "~/db/schema";
import { decryptToken, encryptToken, keyIdOf } from "~/lib/stripe/encryption";
import {
  reencryptConnectionTokens,
  reencryptDkimKeys,
  reencryptIntegrations,
  reencryptSlackWebhooks,
} from "~/lib/stripe/key-rotation.server";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addTool } from "./helpers/integrations";
import { addAccount, addConnection } from "./helpers/seed";

// The ciphertext carries a key id so a rotation can tell which key encrypted a value.

const KEY_A = "a".repeat(64);
const KEY_B = "b".repeat(64);

const envA = { ENCRYPTION_KEY: KEY_A } as unknown as Env; // id defaults to k1
const envRotated = {
  ENCRYPTION_KEY: KEY_B,
  ENCRYPTION_KEY_ID: "k2",
  ENCRYPTION_KEYS_OLD: `k1:${KEY_A}`,
} as unknown as Env;

describe("key rotation re-encrypts stored secrets", () => {
  it("moves a connected tool's sealed address and secret", async () => {
    const { sqlite, db } = createInMemoryDb();
    addAccount(sqlite);
    await addTool(sqlite, { sealedConfig: await encryptToken(envA, "config") });
    expect(await reencryptIntegrations(envRotated, db)).toMatchObject({ scanned: 1, rewritten: 1 });
    const [row] = await db.select().from(integrations);
    expect(keyIdOf(row!.sealedConfig)).toBe("k2");
    expect(await decryptToken(envRotated, row!.sealedConfig)).toBe("config");
  });

  /** A connection row holding whatever ciphertext the test wants. */
  function seed(
    sqlite: ReturnType<typeof createInMemoryDb>["sqlite"],
    id: string,
    token: string | null,
  ) {
    addAccount(sqlite, { id: `acct_${id}` });
    addConnection(sqlite, { id, accountId: `acct_${id}`, stripeAccessToken: token });
  }

  it("moves every stale row onto the active key, reports the counts, and a second run rewrites nothing", async () => {
    const { sqlite, db } = createInMemoryDb();
    seed(sqlite, "conn_old", await encryptToken(envA, "tok-old"));
    seed(sqlite, "conn_current", await encryptToken(envRotated, "tok-current"));
    seed(sqlite, "conn_null", null);

    const report = await reencryptConnectionTokens(envRotated, db);

    expect(report.scanned).toBe(2);
    expect(report.rewritten).toBe(1);
    expect(report.alreadyActive).toBe(1);
    expect(report.failures).toEqual([]);
    expect(report.activeKeyId).toBe("k2");

    const rows = await db.select().from(stripeConnections);
    for (const row of rows) {
      if (!row.stripeAccessToken) continue;
      expect(keyIdOf(row.stripeAccessToken)).toBe("k2");
    }
    const moved = rows.find((r) => r.id === "conn_old")!;
    expect(await decryptToken(envRotated, moved.stripeAccessToken!)).toBe("tok-old");

    const second = await reencryptConnectionTokens(envRotated, db);
    expect(second.rewritten).toBe(0);
    expect(second.alreadyActive).toBe(2);
  });

  it("leaves a token replaced while the rotation ran", async () => {
    const { sqlite, db } = createInMemoryDb();
    seed(sqlite, "conn_old", await encryptToken(envA, "tok-old"));
    const fresh = await encryptToken(envRotated, "tok-new");
    const update = db.update.bind(db);
    vi.spyOn(db, "update").mockImplementation(((table: never) => {
      sqlite.prepare("UPDATE stripe_connections SET stripe_access_token = ?").run(fresh);
      return update(table);
    }) as never);
    await reencryptConnectionTokens(envRotated, db);
    const [row] = await db.select().from(stripeConnections);
    expect(row!.stripeAccessToken).toBe(fresh);
  });

  it("a row it cannot read is REPORTED, not thrown past, and carries no token material", async () => {
    const { sqlite, db } = createInMemoryDb();
    const unreadable = await encryptToken(
      { ENCRYPTION_KEY: KEY_B, ENCRYPTION_KEY_ID: "kX" } as unknown as Env,
      "unreadable",
    );
    seed(sqlite, "conn_bad", unreadable);

    const report = await reencryptConnectionTokens(envRotated, db);

    expect(report.rewritten).toBe(0);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0].connectionId).toBe("conn_bad");
    expect(report.failures[0].reason).toMatch(/No key for id 'kX'/);
    expect(JSON.stringify(report)).not.toContain(unreadable);
  });

  it("the sealed Slack webhook URLs move onto the active key too", async () => {
    const { sqlite, db } = createInMemoryDb();
    const url = "https://hooks.slack.com/services/T/B/x";
    addAccount(sqlite, { slackWebhookUrl: await encryptToken(envA, url) });

    const report = await reencryptSlackWebhooks(envRotated, db);

    expect(report).toMatchObject({ scanned: 1, rewritten: 1, failures: [] });
    const [row] = await db.select().from(accounts);
    expect(keyIdOf(row.slackWebhookUrl!)).toBe("k2");
    expect(await decryptToken(envRotated, row.slackWebhookUrl!)).toBe(url);
  });

  it("moves a sending domain's DKIM key too", async () => {
    const { sqlite, db } = createInMemoryDb();
    seed(sqlite, "c", null);
    await db
      .update(stripeConnections)
      .set({ senderDkimPrivateKey: await encryptToken(envA, "dkim") });
    expect(await reencryptDkimKeys(envRotated, db)).toMatchObject({ scanned: 1, rewritten: 1 });
    const [row] = await db.select().from(stripeConnections);
    expect(keyIdOf(row.senderDkimPrivateKey!)).toBe("k2");
    expect(await decryptToken(envRotated, row.senderDkimPrivateKey!)).toBe("dkim");
  });
});
