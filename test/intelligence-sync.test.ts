import type Stripe from "stripe";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DAY_MS, INTELLIGENCE_SYNC_BUDGET_MS } from "~/lib/constants";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection } from "./helpers/seed";

// The nightly sync against a pretend Stripe account and real SQLite.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  /** Customer id to the prices of its active subscription. */
  customers: new Map<string, unknown[]>(),
  onCustomer: (_id: string) => {},
}));

vi.mock("~/db", async (orig) => ({ ...(await orig<object>()), getDb: () => harness.db }));
vi.mock("~/lib/stripe/connection-client", async (orig) => {
  async function* list<T>(rows: T[]) {
    yield* rows;
  }
  return {
    ...(await orig<object>()),
    canReachConnection: () => true,
    reachConnection: async () => ({
      customers: {
        list: async function* () {
          for (const id of harness.customers.keys()) {
            harness.onCustomer(id);
            yield { id, name: `Name ${id}`, email: `${id}@example.test`, created: 1_700_000_000 };
          }
        },
      },
      subscriptions: {
        list: ({ customer }: { customer: string }) =>
          list(
            harness.customers.get(customer)!.map((price) => ({
              status: "active",
              created: 1_700_000_000,
              currency: "usd",
              cancel_at: null,
              discounts: [],
              schedule: null,
              items: { data: [{ price, quantity: 15, discounts: [] }] },
            })),
          ),
      },
      invoices: { list: () => list([]) },
      charges: { list: () => list([]) },
      products: { retrieve: async () => ({ name: "Pro" }) },
      prices: {
        retrieve: async (_id: string, { expand }: { expand: string[] }) => {
          expect(expand).toEqual(["tiers"]);
          return {
            tiers_mode: "graduated",
            tiers: [
              { up_to: 10, unit_amount_decimal: "100", flat_amount_decimal: "500" },
              { up_to: null, unit_amount_decimal: "50", flat_amount_decimal: null },
            ],
          };
        },
      },
    }),
  };
});

const { runIntelligenceSyncForAllAccounts } = await import("~/lib/intelligence/sync.server");
const { getMrrAnalytics } = await import("~/lib/dashboard/stats.server");
const { tieredCents } = await import("~/lib/intelligence/subscription-terms");
const schema = await import("~/db/schema");

const NIGHT = Date.UTC(2026, 9, 14, 3);
const price = (unit: string, over: object = {}) => ({
  id: `price_${unit}`,
  product: "prod_1",
  billing_scheme: "per_unit",
  unit_amount: unit.includes(".") ? null : Number(unit),
  unit_amount_decimal: unit,
  recurring: { interval: "month", interval_count: 1, usage_type: "licensed" },
  ...over,
});

let db: ReturnType<typeof createInMemoryDb>["db"];
beforeEach(() => {
  const made = createInMemoryDb();
  db = made.db;
  harness.db = db;
  harness.customers = new Map([
    ["cus_a", [price("100")]],
    ["cus_b", [price("200")]],
  ]);
  harness.onCustomer = () => {};
  addAccount(made.sqlite, { id: "acct_1" });
  addConnection(made.sqlite, { accountId: "acct_1" });
});

const run = async (atMs: number) => {
  const [result] = await runIntelligenceSyncForAllAccounts({} as Env, atMs);
  expect(result.error).toBeNull();
  return result;
};
const snapshots = () =>
  db.select().from(schema.mrrSnapshots).orderBy(schema.mrrSnapshots.snapshotDate);

describe("the nightly sync's MRR movements", () => {
  it("counts a customer gone from Stripe as churned on one night, not on every night after", async () => {
    await run(NIGHT);
    harness.customers.delete("cus_b");
    await run(NIGHT + DAY_MS);
    await run(NIGHT + 2 * DAY_MS);
    expect((await snapshots()).map((s) => [s.totalMrrCents, s.churnMrrCents])).toEqual([
      [4500, 0],
      [1500, 3000],
      [1500, 0],
    ]);
    const [gone] = await db
      .select()
      .from(schema.customerContext)
      .where(eq(schema.customerContext.stripeCustomerId, "cus_b"));
    expect(gone).toMatchObject({ mrrContributionCents: 0, activeSubscriptionsCount: 0 });
  });

  it("keeps the day's movements when the sync runs again the same day", async () => {
    await run(NIGHT);
    // Canceled, and still a Stripe customer.
    harness.customers.set("cus_b", []);
    await run(NIGHT + DAY_MS);
    harness.customers.set("cus_c", [price("10")]);
    await run(NIGHT + DAY_MS + 3_600_000);
    const days = await snapshots();
    expect(days).toHaveLength(2);
    // Began the day at 4500: 3000 churned in the first run, 150 new in the second.
    expect(days[1]).toMatchObject({
      totalMrrCents: 1650,
      churnMrrCents: 3000,
      churnedCustomersCount: 1,
      newMrrCents: 150,
      netRevenueRetentionBps: 3333,
      currency: "usd",
    });
  });
});

describe("what a price bills", () => {
  it("reads a fraction of a cent and a tiered price, and counts no usage", async () => {
    const recurring = { interval: "month", interval_count: 1, usage_type: "metered" };
    harness.customers = new Map([
      ["cus_decimal", [price("0.4")]],
      ["cus_tiered", [price("1", { billing_scheme: "tiered" })]],
      ["cus_metered", [price("2", { billing_scheme: "tiered", recurring })]],
    ]);
    await run(NIGHT);
    const rows = await db.select().from(schema.customerContext);
    expect(
      Object.fromEntries(rows.map((r) => [r.stripeCustomerId, r.mrrContributionCents])),
    ).toEqual({ cus_decimal: 6, cus_tiered: 1750, cus_metered: 0 });
  });

  it("bills a volume price wholly at the tier its quantity reaches", () => {
    const volume = {
      tiers_mode: "volume",
      tiers: [
        { up_to: 10, unit_amount_decimal: "100", flat_amount_decimal: null },
        { up_to: null, unit_amount_decimal: "50", flat_amount_decimal: "300" },
      ],
    } as unknown as Stripe.Price;
    expect([10, 11].map((quantity) => tieredCents(volume, quantity))).toEqual([1000, 850]);
  });
});

describe("a run that cannot finish", () => {
  it("writes nothing back for an account deleted while Stripe was read", async () => {
    await run(NIGHT);
    harness.onCustomer = (id) => {
      if (id !== "cus_b") return;
      // As the deletion's scrub leaves it (account-scrub.server.ts).
      harness.onCustomer = () => {};
      void db.delete(schema.customerContext).run();
      void db.delete(schema.mrrSnapshots).run();
      void db
        .update(schema.accounts)
        .set({ deletedAt: new Date(NIGHT), mrrEstimateCents: null })
        .run();
    };
    await run(NIGHT + DAY_MS);
    expect(await db.select().from(schema.customerContext)).toEqual([]);
    expect(await snapshots()).toEqual([]);
    const [account] = await db.select().from(schema.accounts);
    expect(account.mrrEstimateCents).toBeNull();
  });

  it("stops at its time, keeps the last whole snapshot, and is reported incomplete until one finishes", async () => {
    await run(NIGHT);
    expect((await getMrrAnalytics(db, "acct_1", NIGHT)).incomplete).toBe(false);

    const clock = vi.spyOn(Date, "now");
    const started = Date.now();
    harness.onCustomer = (id) => {
      if (id === "cus_b") clock.mockReturnValue(started + INTELLIGENCE_SYNC_BUDGET_MS + 60_000);
    };
    const cut = await run(NIGHT + DAY_MS);
    clock.mockRestore();
    expect(cut).toMatchObject({ truncated: true, snapshotWritten: false, customersProcessed: 1 });
    expect(await snapshots()).toHaveLength(1);
    expect((await getMrrAnalytics(db, "acct_1", NIGHT + DAY_MS)).incomplete).toBe(true);

    harness.onCustomer = () => {};
    await run(NIGHT + 2 * DAY_MS);
    expect((await getMrrAnalytics(db, "acct_1", NIGHT + 2 * DAY_MS)).incomplete).toBe(false);
  });
});
