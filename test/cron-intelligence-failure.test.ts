import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";

import { accounts, stripeConnections } from "~/db";

import { createInMemoryDb } from "./helpers/inmemory-db";

const runs = vi.hoisted(() => ({
  sync: null as unknown[] | null,
  ai: [] as unknown[],
  db: null as unknown,
  stripeError: null as unknown,
}));
vi.mock("~/db", async (orig) => ({
  ...(await orig<object>()),
  getDb: () => runs.db,
}));
vi.mock("~/lib/stripe/connection-client", async (orig) => ({
  ...(await orig<object>()),
  reachConnection: async () => {
    throw runs.stripeError;
  },
}));
vi.mock("~/lib/intelligence/sync.server", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("~/lib/intelligence/sync.server")>();
  return {
    ...real,
    runIntelligenceSyncForAllAccounts: async (
      ...args: Parameters<typeof real.runIntelligenceSyncForAllAccounts>
    ) => runs.sync ?? real.runIntelligenceSyncForAllAccounts(...args),
  };
});
vi.mock("~/lib/intelligence/ai-run.server", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("~/lib/intelligence/ai-run.server")
  >()),
  runIntelligenceAiForAllAccounts: async () => runs.ai,
}));

const { CRON_JOBS } = await import("~/lib/cron/registry");
const { runIntelligenceSyncForAllAccounts } =
  await import("~/lib/intelligence/sync.server");

const handler = (name: string) =>
  CRON_JOBS.find((j) => j.name === name)!.handler;

// runScheduledJobs alerts and records a failed run only when the handler throws, so an account
// whose sync or AI run failed (a revoked token, a Stripe outage) must not read as a successful run.
it("intelligence throws when a sync or AI account failed, and succeeds when none did", async () => {
  runs.sync = [
    {
      accountId: "a",
      customersProcessed: 3,
      snapshotWritten: true,
      truncated: false,
      error: null,
    },
    {
      accountId: "b",
      customersProcessed: 0,
      snapshotWritten: false,
      truncated: false,
      error: "x",
    },
  ];
  await expect(handler("intelligence")({} as Env)).rejects.toThrow(
    /sync failed: 1 of 2 accounts failed/,
  );
  runs.sync = [runs.sync[0]];
  await expect(handler("intelligence")({} as Env)).resolves.toMatchObject({
    rowsProcessed: 3,
  });
  runs.ai = [{ accountId: "a", customersScored: 0, error: "boom" }];
  await expect(handler("intelligence")({} as Env)).rejects.toThrow(
    /ai failed: 1 of 1 accounts failed.*; sync: 1 accounts/,
  );
});

// Stripe answers account_invalid when the connected account is deleted or its grant revoked; the
// sync disconnects it and skips it. Any other Stripe error still fails the account.
it("the sync disconnects a connection Stripe no longer grants, and fails on other errors", async () => {
  runs.sync = null;
  const now = new Date("2026-12-03T03:00:00.000Z");
  const { db } = createInMemoryDb();
  runs.db = db;
  await db
    .insert(accounts)
    .values({ id: "acc_a", name: "A", createdAt: now, currency: "usd" });
  await db.insert(stripeConnections).values({
    id: "sc_a",
    accountId: "acc_a",
    stripeUserId: "acct_gone",
    stripeAccessToken: "enc",
    isPrimary: true,
    connectedAt: now,
    createdAt: now,
  });
  const disconnectedAt = async () =>
    (
      await db
        .select()
        .from(stripeConnections)
        .where(eq(stripeConnections.id, "sc_a"))
    )[0].disconnectedAt;

  runs.stripeError = Object.assign(new Error("rate limited"), {
    code: "rate_limit",
  });
  const [failed] = await runIntelligenceSyncForAllAccounts(
    {} as Env,
    now.getTime(),
  );
  expect(failed.error).toBe("rate limited");
  expect(await disconnectedAt()).toBeNull();

  runs.stripeError = Object.assign(new Error("no access"), {
    code: "account_invalid",
  });
  const [skipped] = await runIntelligenceSyncForAllAccounts(
    {} as Env,
    now.getTime(),
  );
  expect(skipped).toMatchObject({
    accountId: "acc_a",
    error: null,
    snapshotWritten: false,
  });
  expect(await disconnectedAt()).not.toBeNull();
});
