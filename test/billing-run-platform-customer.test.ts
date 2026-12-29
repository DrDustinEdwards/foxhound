import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection, addFailedPayment } from "./helpers/seed";

// These tests exercise charging itself, so the platform charges switch (PLATFORM_CHARGES_ENABLED, app/lib/billing/charges-switch.ts) is on here.
vi.mock("~/lib/billing/charges-switch", () => ({
  PLATFORM_CHARGES_ENABLED: true,
  PLATFORM_TAX_ENABLED: false,
}));

// A billable account with no platform customer gets one (with the billing email) and an invoice against it.

const ACCOUNT_ID = "acc_no_customer";
const RUN_MS = new Date("2026-08-01T04:00:00.000Z").getTime();

const harness = vi.hoisted(() => ({
  db: null as unknown,
  calls: [] as Array<{ method: string; args: unknown[] }>,
  failCharge: false,
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/money/execute", async () => ({
  executeMoneyWrite: (await import("./helpers/inmemory-db")).moneyWriteOn(() => harness.db),
}));

vi.mock("~/lib/stripe/client", () => {
  const record =
    (method: string, result: unknown) =>
    async (...args: unknown[]) => {
      harness.calls.push({ method, args });
      return result;
    };
  return {
    getStripe: () => ({
      accounts: {
        retrieve: record("accounts.retrieve", {
          business_profile: { support_email: "billing@example.com" },
          email: "acct@example.com",
        }),
      },
      customers: {
        create: record("customers.create", { id: "cus_created" }),
        // A brand-new customer: no card yet, email set at creation.
        retrieve: record("customers.retrieve", {
          id: "cus_created",
          email: "billing@example.com",
          invoice_settings: { default_payment_method: null },
          default_source: null,
        }),
        update: record("customers.update", {}),
      },
      invoices: {
        create: async (...args: unknown[]) => {
          harness.calls.push({ method: "invoices.create", args });
          if (harness.failCharge) throw new Error("stripe is down");
          return { id: "in_new" };
        },
        finalizeInvoice: record("invoices.finalizeInvoice", {
          id: "in_new",
          hosted_invoice_url: "https://pay/new",
        }),
      },
      invoiceItems: { create: record("invoiceItems.create", { id: "ii_1" }) },
    }),
  };
});

const { runAccountBilling } = await import("~/lib/billing/run");
const { billingFailureError } = await import("~/lib/cron/alerts.server");
const schema = await import("~/db/schema");
const { user } = await import("~/db/auth-schema");

async function seed() {
  const { db, sqlite } = createInMemoryDb();
  harness.db = db;
  harness.calls = [];
  harness.failCharge = false;
  addAccount(sqlite, { id: ACCOUNT_ID, platformStripeCustomerId: null });
  await db.insert(user).values({ id: "user_1", name: "Owner", email: "login@example.com" });
  await db.insert(schema.accountMembers).values({
    id: "mem_1",
    accountId: ACCOUNT_ID,
    userId: "user_1",
    role: "owner",
    status: "active",
  });
  addConnection(sqlite, { accountId: ACCOUNT_ID, stripeUserId: "acct_merchant" });
  addFailedPayment(sqlite, { accountId: ACCOUNT_ID, amountCents: 10_000, status: "recovered" });
  await db.insert(schema.recoveredPayments).values({
    id: "rec_1",
    accountId: ACCOUNT_ID,
    failedPaymentId: "fp_1",
    recoveredAt: new Date("2026-06-20T00:00:00.000Z"),
    amountCents: 10_000,
    currency: "usd",
    recoveryMethod: "foxhound_retry",
    attributionKind: "foxhound_retry",
  });
  return db;
}

describe("an account with billable lines and no platform customer", () => {
  it("gets a platform customer with the billing email, stored, and an invoice against it", async () => {
    const db = await seed();

    const result = await runAccountBilling({} as Env, { accountId: ACCOUNT_ID, nowMs: RUN_MS });

    const create = harness.calls.find((c) => c.method === "customers.create");
    expect(create).toBeTruthy();
    expect((create!.args[0] as Record<string, unknown>).email).toBe("billing@example.com");
    expect((create!.args[1] as Record<string, unknown>).idempotencyKey).toBe(
      `platform-customer-create:${ACCOUNT_ID}`,
    );

    const [account] = await db
      .select({ id: schema.accounts.platformStripeCustomerId })
      .from(schema.accounts)
      .where(eq(schema.accounts.id, ACCOUNT_ID));
    expect(account.id).toBe("cus_created");

    const invoice = harness.calls.find((c) => c.method === "invoices.create");
    expect((invoice!.args[0] as Record<string, unknown>).customer).toBe("cus_created");
    expect((invoice!.args[0] as Record<string, unknown>).collection_method).toBe("send_invoice");
    expect(result.invoices[0].charged).toBe(true);
    expect(result.invoices[0].chargeFailed).toBe(false);
  });

  it("an invoice Stripe would not take is reported as owed and not charged, and the alert names the account", async () => {
    await seed();
    harness.failCharge = true;

    const result = await runAccountBilling({} as Env, { accountId: ACCOUNT_ID, nowMs: RUN_MS });

    expect(result.invoices[0]).toMatchObject({ applied: true, charged: false, chargeFailed: true });
    expect(billingFailureError([], new Date(RUN_MS), [ACCOUNT_ID])).toContain(
      `1 account(s) were invoiced for`,
    );
    expect(billingFailureError([], new Date(RUN_MS), [])).toBeNull();
  });
});
