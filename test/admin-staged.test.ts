import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import { adminContext } from "~/lib/admin/context";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount } from "./helpers/seed";

const harness = vi.hoisted(() => ({ db: null as unknown, duringApply: null as unknown }));
vi.mock("~/lib/admin/brake.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/admin/brake.server")>()),
  releaseBrake: async (db: { select: () => { from: (t: unknown) => Promise<unknown[]> } }) => {
    const { stagedChanges } = await import("~/db/schema");
    harness.duringApply = await db.select().from(stagedChanges);
    return { affectedCount: 0 };
  },
}));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { action } = await import("~/routes/admin/staged");
const schema = await import("~/db/schema");
const { stageChange } = await import("~/lib/admin/staged.server");

const CONFIRMER = "dustin@foxhound.test";
const REQUESTER = "agent-acting-for@foxhound.test";
const NOW = new Date();

const fakeContext = {
  get(key: unknown) {
    if (key === cloudflareContext) return { env: {} as Env, ctx: {} as ExecutionContext };
    if (key === adminContext) return { email: CONFIRMER };
    throw new Error("unexpected context key");
  },
} as unknown as Parameters<typeof action>[0]["context"];

function post(fields: Record<string, string>) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  return new Request("http://localhost/admin/staged", { method: "POST", body });
}

async function seedPausedMerchant() {
  const { db, sqlite } = createInMemoryDb();
  harness.db = db;
  addAccount(sqlite, { id: "acct_a", processingPaused: true });
  const staged = await stageChange(db, {
    kind: "resume_account",
    accountId: "acct_a",
    requestedBy: REQUESTER,
    requestedVia: "admin-api",
    now: NOW,
  });
  if (!staged.ok) throw new Error(staged.error);
  return { db, id: staged.value.id };
}

const run = (fields: Record<string, string>) =>
  action({
    context: fakeContext,
    request: post(fields),
    params: {},
  } as never) as unknown as Promise<{
    data: { ok: boolean; error?: string };
  }>;

describe("/admin/staged", () => {
  it("confirm applies it under the SIGNED-IN admin, not the requester", async () => {
    const { db, id } = await seedPausedMerchant();
    const result = await run({ intent: "confirm", id, confirm: "" });
    expect(result.data.ok).toBe(true);
    const [account] = await db
      .select()
      .from(schema.accounts)
      .where(eq(schema.accounts.id, "acct_a"));
    expect(account.processingPaused).toBe(false);
    const [row] = await db
      .select()
      .from(schema.stagedChanges)
      .where(eq(schema.stagedChanges.id, id));
    expect([row.status, row.decidedBy]).toEqual(["confirmed", CONFIRMER]);
  });

  it("reject leaves the merchant paused", async () => {
    const { db, id } = await seedPausedMerchant();
    const result = await run({ intent: "reject", id });
    expect(result.data.ok).toBe(true);
    const [account] = await db
      .select()
      .from(schema.accounts)
      .where(eq(schema.accounts.id, "acct_a"));
    expect(account.processingPaused).toBe(true);
  });

  it("two admins confirming at once: one applies it, and only that one is audited", async () => {
    const { db, id } = await seedPausedMerchant();
    const results = await Promise.all([
      run({ intent: "confirm", id, confirm: "" }),
      run({ intent: "confirm", id, confirm: "" }),
    ]);
    expect(results.map((r) => r.data.ok).sort()).toEqual([false, true]);
    const confirms = (await db.select().from(schema.adminAuditLog)).filter(
      (r) => r.action === "staged.confirm",
    );
    expect(confirms).toHaveLength(1);
  });

  it("a merchant paused again for another reason since the request is not resumed", async () => {
    const { db, id } = await seedPausedMerchant();
    // Staged against a pause with no reason; since then it was resumed and the brake took it.
    await db
      .update(schema.accounts)
      .set({ pauseReason: "brake" })
      .where(eq(schema.accounts.id, "acct_a"));
    const result = await run({ intent: "confirm", id, confirm: "" });
    expect(result.data.ok).toBe(false);
    expect(result.data.error).toMatch(/has changed since it was requested/);
    const [account] = await db.select().from(schema.accounts);
    expect(account.processingPaused).toBe(true);
    const [row] = await db.select().from(schema.stagedChanges);
    expect(row.status).toBe("pending");
    // Still rejectable.
    expect((await run({ intent: "reject", id })).data.ok).toBe(true);
  });

  it("a retried request is answered with the change already waiting", async () => {
    const { db, id } = await seedPausedMerchant();
    const again = () =>
      stageChange(db, {
        kind: "resume_account",
        accountId: "acct_a",
        requestedBy: REQUESTER,
        requestedVia: "admin-api",
        now: new Date(),
      });
    expect(await again()).toMatchObject({ ok: true, value: { id } });
    expect(await db.$count(schema.stagedChanges)).toBe(1);
  });

  it("a change is applying, not confirmed, until it has applied", async () => {
    const { db } = createInMemoryDb();
    harness.db = db;
    const staged = await stageChange(db, {
      kind: "release_brake",
      requestedBy: REQUESTER,
      requestedVia: "admin-api",
      now: NOW,
    });
    if (!staged.ok) throw new Error(staged.error);
    const result = await run({ intent: "confirm", id: staged.value.id, confirm: "RESUME ALL" });
    expect(result.data.ok).toBe(true);
    expect((harness.duringApply as { status: string }[]).map((r) => r.status)).toEqual([
      "applying",
    ]);
    const [row] = await db.select().from(schema.stagedChanges);
    expect([row.status, row.result]).toEqual(["confirmed", { resumed: 0 }]);
  });

  it("an unknown intent changes nothing", async () => {
    const { db, id } = await seedPausedMerchant();
    const result = await run({ intent: "apply-everything", id });
    expect(result.data.ok).toBe(false);
    const [row] = await db
      .select()
      .from(schema.stagedChanges)
      .where(eq(schema.stagedChanges.id, id));
    expect(row.status).toBe("pending");
  });
});
