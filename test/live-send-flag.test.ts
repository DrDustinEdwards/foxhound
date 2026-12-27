import { describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount } from "./helpers/seed";

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { SendGates } = await import("~/lib/email/dispatch");
const env = {} as Env;

async function liveSends(accountId: string | null): Promise<boolean> {
  const job = { to: "buyer@example.com", accountId };
  return (await SendGates.read(env, [job])).liveSends(job);
}

// The flag is asserted against the real migrations, so "defaults OFF" is the actual column default.

function seedAccount(over: { liveSendsEnabled?: boolean } = {}) {
  const { sqlite, db } = createInMemoryDb();
  harness.db = db;
  addAccount(sqlite, { id: "acc_1", ...over });
}

describe("live-send flag: the column defaults OFF against the real schema", () => {
  it("a freshly created account cannot send live mail", async () => {
    seedAccount();
    expect(await liveSends("acc_1")).toBe(false);
  });

  it("an account switched ON can send", async () => {
    seedAccount({ liveSendsEnabled: true });
    expect(await liveSends("acc_1")).toBe(true);
  });

  it.each(["acc_does_not_exist", null])("FAILS CLOSED for account %s", async (accountId) => {
    seedAccount();
    expect(await liveSends(accountId)).toBe(false);
  });

  it("refuses to answer for an account the read did not cover", async () => {
    // A read for one batch must never answer "not held" for a job outside it.
    seedAccount();
    const gates = await SendGates.read(env, [{ to: "buyer@example.com", accountId: "acc_1" }]);
    expect(() => gates.liveSends({ to: "buyer@example.com", accountId: "acc_2" })).toThrow();
    expect(() => gates.suppressed({ to: "other@example.com", accountId: "acc_1" })).toThrow();
  });
});
