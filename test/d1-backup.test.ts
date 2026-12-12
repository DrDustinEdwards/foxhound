import { BackupIncomplete, CREDENTIAL_COLUMN } from "@dustinedwards/d1-dump";
import { describe, expect, it } from "vitest";

import { d1BackupStatus, runD1Backup } from "~/lib/backup/d1-backup";

import { createInMemoryDb, d1Over } from "./helpers/inmemory-db";

describe("the nightly dump's credential check on stripe_connections", () => {
  it("passes the publishable key (public by design, shown to every customer's browser) and still stops the access token", () => {
    expect(CREDENTIAL_COLUMN.test("stripe_publishable_key")).toBe(false);
    expect(CREDENTIAL_COLUMN.test("stripe_access_token")).toBe(true);
  });
});

describe("runD1Backup and d1BackupStatus without a bucket", () => {
  it("the job fails loudly while BACKUPS is unbound", async () => {
    await expect(runD1Backup({} as Env, new Date())).rejects.toThrow(/BACKUPS R2 binding/);
  });

  it("health says so instead of reporting a fake age", async () => {
    const status = await d1BackupStatus({} as Env);
    expect(status.age_hours).toBeNull();
    expect(status.warning).toMatch(/no backup bucket/);
  });

  it("a stale dump (30 hours old) warns", async () => {
    const exported = new Date("2026-10-08T03:00:00.000Z").toISOString();
    const marker = JSON.stringify({
      exported_at: exported,
      keys: [],
      tables: [],
      fts: [],
      excluded: [],
    });
    const bucket = {
      put: async () => undefined,
      // The dump's marker, and for each files copy (files/<name>/_complete.json) the pass's marker.
      get: async (key: string) => ({
        text: async () =>
          key.startsWith("files/") ? JSON.stringify({ finished_at: exported }) : marker,
      }),
      list: async () => ({
        objects: [{ key: "backups/json/2026-10-08T03-00-00Z/_complete.json" }],
        delimitedPrefixes: ["backups/json/2026-10-08T03-00-00Z/"],
        truncated: false,
      }),
    };
    const status = await d1BackupStatus(
      { BACKUPS: bucket } as unknown as Env,
      new Date("2026-10-09T09:00:00.000Z"),
    );
    expect(status.warning).toMatch(/30h ago/);
    expect(status.age_hours).toBeGreaterThan(26);
  });
});

describe("the nightly dump over the schema every migration builds", () => {
  // The credential check runs before the first write, so a bucket whose put
  // refuses shows the check passed: the run got as far as writing the dump.
  const reached = async () => {
    throw new Error("reached the dump");
  };
  const refusingBucket = {
    put: reached,
    createMultipartUpload: reached,
    get: async () => null,
    head: async () => null,
    list: async () => ({ objects: [], delimitedPrefixes: [], truncated: false }),
    delete: async () => undefined,
  };
  const run = (sqlite: ReturnType<typeof createInMemoryDb>["sqlite"]) =>
    runD1Backup({ DB: d1Over(sqlite), BACKUPS: refusingBucket } as unknown as Env, new Date());

  it("holds no credential-looking column outside an excluded table or the allow list", async () => {
    const { sqlite } = createInMemoryDb();
    const failure: unknown = await run(sqlite).catch((error: unknown) => error);
    expect(failure instanceof BackupIncomplete ? failure.problems : []).toEqual([]);
    expect(failure).toMatchObject({ message: "reached the dump" });
  });

  it("refuses a new table with a token column, so the check above is live", async () => {
    const { sqlite } = createInMemoryDb();
    sqlite.exec("CREATE TABLE later_feature (id TEXT PRIMARY KEY, refresh_token TEXT)");
    await expect(run(sqlite)).rejects.toThrow(/later_feature has credential-looking column/);
  });
});
