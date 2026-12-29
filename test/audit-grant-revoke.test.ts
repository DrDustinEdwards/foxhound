import { beforeEach, describe, expect, it, vi } from "vitest";

import { AUDIT_QUEUE_NAME } from "~/lib/queue/constants";
import { handleQueueBatch } from "~/lib/queue/consumer";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection } from "./helpers/seed";

// The audit grant revoke runs through the queue consumer, and never while a Foxhound account holds the Stripe account live.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  deauthorized: [] as string[],
  ok: true,
  queued: [] as { body: unknown; options: unknown }[],
}));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/stripe/connect", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/stripe/connect")>()),
  deauthorizeConnectedAccount: async (_env: Env, stripeUserId: string) => {
    harness.deauthorized.push(stripeUserId);
    return harness.ok ? { ok: true } : { ok: false, error: "stripe unavailable" };
  },
}));

const ENV = {
  AUDIT_QUEUE: {
    send: async (body: unknown, options: unknown) => void harness.queued.push({ body, options }),
  },
} as unknown as Env;
const STRIPE = "acct_1Audited";

let sqlite: ReturnType<typeof createInMemoryDb>["sqlite"];
beforeEach(() => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  harness.deauthorized = [];
  harness.ok = true;
  harness.queued = [];
  addAccount(sqlite);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

async function deliver(attempts = 1, round?: number): Promise<"ack" | "retry"> {
  let verdict: "ack" | "retry" | null = null;
  await handleQueueBatch(
    {
      queue: AUDIT_QUEUE_NAME,
      messages: [
        {
          id: "m1",
          attempts,
          body: { kind: "audit-grant-revoke", stripeAccountId: STRIPE, round },
          ack: () => (verdict = "ack"),
          retry: () => (verdict = "retry"),
        },
      ],
    } as unknown as MessageBatch<unknown>,
    ENV,
  );
  return verdict!;
}

describe("revoking the anonymous audit's Stripe grant", () => {
  it("revokes it when no Foxhound account holds the Stripe account, including a disconnected one", async () => {
    addConnection(sqlite, { stripeUserId: STRIPE, disconnectedAt: new Date(2000) });
    expect(await deliver()).toBe("ack");
    expect(harness.deauthorized).toEqual([STRIPE]);
  });

  it("skips it when any Foxhound account holds the Stripe account live", async () => {
    addConnection(sqlite, { stripeUserId: STRIPE });
    expect(await deliver()).toBe("ack");
    expect(harness.deauthorized).toEqual([]);
  });

  it("retries a failed revoke once, then queues it again for a week before giving up", async () => {
    harness.ok = false;
    expect(await deliver(1)).toBe("retry");
    expect(harness.queued).toEqual([]);
    expect(await deliver(2)).toBe("ack");
    expect(harness.queued).toEqual([
      {
        body: { kind: "audit-grant-revoke", stripeAccountId: STRIPE, round: 1 },
        options: { delaySeconds: 43200 },
      },
    ]);
    expect(await deliver(2, 14)).toBe("ack");
    expect(harness.queued).toHaveLength(1);
    expect(harness.deauthorized).toEqual([STRIPE, STRIPE, STRIPE]);
  });
});
