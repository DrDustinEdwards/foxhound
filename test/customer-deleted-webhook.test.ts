import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type Database from "better-sqlite3";

import { createInMemoryDb } from "./helpers/inmemory-db";

// customer.deleted: the merchant erased a person in Stripe, so Foxhound stops writing to them and holds nothing
// personal about them, while the payments and the fee evidence stay.

const harness = vi.hoisted(() => ({ db: null as unknown, seen: new Set<string>() }));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/money/execute", async () => ({
  executeMoneyWrite: (await import("./helpers/inmemory-db")).moneyWriteOn(
    () => harness.db,
    () => harness.seen,
  ),
}));

const schema = await import("~/db/schema");
const { processConnectedWebhook } = await import("~/lib/webhooks/process");
const { hashRecipient } = await import("~/lib/email/dispatch");
const { queryDueRecoverySteps } = await import("~/lib/cron/due-steps");

const NOW = new Date("2026-12-01T00:00:00Z");
const PAST = new Date("2026-11-01T00:00:00Z");
const EMAIL = "ada.secret@example.com";
const NAME = "Ada Secretname";
const env = {} as Env;

let db: ReturnType<typeof createInMemoryDb>["db"];
let sqlite: Database.Database;

const event = (id: string, type: string, object: Record<string, unknown>) =>
  ({
    id,
    type,
    account: "acct_s",
    livemode: true,
    created: 1,
    data: { object },
  }) as unknown as Stripe.Event;
const deleted = (id = "evt_del") =>
  event(id, "customer.deleted", { id: "cus_1", object: "customer", email: EMAIL, name: NAME });

/** Everything Foxhound can hold about one customer, on one account. */
async function seedCustomer(customerId: string, email: string, name: string) {
  const p = customerId;
  const payment = (id: string, status: string) => ({
    id: `${p}_${id}`,
    accountId: "a1",
    stripeConnectionId: "c1",
    stripeEventId: `evt_${p}_${id}`,
    stripeInvoiceId: `in_${p}_${id}`,
    stripeCustomerId: customerId,
    customerEmail: email,
    customerName: name,
    amountCents: 1000,
    currency: "usd",
    declineCategory: "soft",
    detectedAt: PAST,
    notes: `Called ${name}`,
    status,
  });
  await db
    .insert(schema.failedPayments)
    .values([
      payment("active", "active"),
      payment("retrying", "stripe_retrying"),
      payment("recovered", "recovered"),
    ]);
  const step = (id: string, paymentId: string, over: Record<string, unknown> = {}) => ({
    id: `${p}_${id}`,
    accountId: "a1",
    failedPaymentId: `${p}_${paymentId}`,
    stepType: "email_day1",
    scheduledAt: PAST,
    ...over,
  });
  await db.insert(schema.recoverySteps).values([
    step("sent", "recovered", {
      executedAt: PAST,
      result: "email_sent",
      aiSubject: `Hi ${name}`,
      aiBodyHtml: `<p>${name}</p>`,
      clickedAt: PAST,
    }),
    step("due", "active", { customBody: `<p>Dear ${name}</p>` }),
  ]);
  await db.insert(schema.emailSends).values({
    id: `${p}_send`,
    accountId: "a1",
    recoveryStepId: `${p}_sent`,
    recipientHash: await hashRecipient(email),
    template: "t",
    status: "sent",
    idempotencyKey: `${p}_sent:0`,
    createdAt: PAST,
  });
  await db.insert(schema.winBackSequences).values({
    id: `${p}_wb`,
    accountId: "a1",
    stripeCustomerId: customerId,
    stripeSubscriptionId: `sub_${p}`,
    customerEmail: email,
    customerName: name,
    status: "active",
    createdAt: PAST,
  });
  await db.insert(schema.winBackSteps).values({
    id: `${p}_wbs`,
    accountId: "a1",
    winBackSequenceId: `${p}_wb`,
    stepNumber: 1,
    scheduledAt: PAST,
    aiBodyHtml: `<p>${name}</p>`,
  });
  await db.insert(schema.expiringCardAlerts).values({
    accountId: "a1",
    stripeConnectionId: "c1",
    stripeCustomerId: customerId,
    customerEmail: email,
    customerName: name,
    expiresMonth: 12,
    expiresYear: 2026,
    createdAt: PAST,
  });
  await db.insert(schema.customerContext).values({
    id: `${p}_cc`,
    accountId: "a1",
    stripeCustomerId: customerId,
    customerEmail: email,
    customerName: name,
    createdAt: PAST,
    updatedAt: PAST,
  });
  await db.insert(schema.healthScoreHistory).values({
    accountId: "a1",
    customerContextId: `${p}_cc`,
    stripeCustomerId: customerId,
    recordedAt: PAST,
    healthScore: 10,
    healthFactors: [],
    scoreSource: "nightly",
  });
  await db.insert(schema.webhookEvents).values({
    stripeEventId: `evt_old_${p}`,
    eventType: "invoice.payment_failed",
    receivedAt: PAST,
    accountId: "a1",
    payload: { data: { object: { customer: customerId, customer_email: email } } },
  });
}

beforeEach(async () => {
  ({ db, sqlite } = createInMemoryDb());
  harness.db = db;
  harness.seen = new Set();
  await db
    .insert(schema.accounts)
    .values({ id: "a1", name: "Acme", createdAt: PAST, liveSendsEnabled: true });
  await db.insert(schema.stripeConnections).values({
    id: "c1",
    accountId: "a1",
    stripeUserId: "acct_s",
    isPrimary: true,
    livemode: true,
    createdAt: PAST,
  });
  await seedCustomer("cus_1", EMAIL, NAME);
  await seedCustomer("cus_2", "bea.other@example.com", "Bea Othername");
  await db.insert(schema.intelligenceReports).values({
    accountId: "a1",
    reportMonth: PAST,
    narrative: `${NAME} and Bea Othername are at risk.`,
    generatedAt: PAST,
  });
});

/** Every value of every table, to look for a name or an address anywhere. */
function dump(): string {
  const tables = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];
  return JSON.stringify(tables.map((t) => sqlite.prepare(`SELECT * FROM "${t.name}"`).all()));
}
const column = (sql: string) => sqlite.prepare(sql).pluck().all();

describe("customer.deleted", () => {
  it("leaves nothing that names the person, and touches no one else", async () => {
    const hash = await hashRecipient(EMAIL);
    expect(dump()).toContain(EMAIL);
    expect(dump()).toContain(hash);

    expect(await processConnectedWebhook(env, deleted(), NOW)).toEqual({ status: "applied" });

    const after = dump();
    for (const personal of [EMAIL, NAME, hash]) expect(after).not.toContain(personal);
    expect(after).toContain("cus_1 and Bea Othername are at risk.");
    expect(column("SELECT status FROM failed_payments WHERE stripe_customer_id = 'cus_2'")).toEqual(
      ["active", "stripe_retrying", "recovered"],
    );
    expect(column("SELECT count(*) FROM customer_context")).toEqual([1]);
    expect(column("SELECT custom_body FROM recovery_steps WHERE id = 'cus_2_due'")).toEqual([
      "<p>Dear Bea Othername</p>",
    ]);
  });

  it("stops what was still to come and keeps the payments and the click a fee rests on", async () => {
    await processConnectedWebhook(env, deleted(), NOW);
    expect(
      column("SELECT status FROM failed_payments WHERE stripe_customer_id = 'cus_1' ORDER BY id"),
    ).toEqual(["cancelled", "recovered", "cancelled"]);
    expect((await queryDueRecoverySteps(env, NOW)).map((r) => r.stepId)).toEqual(["cus_2_due"]);
    expect(column("SELECT status FROM win_back_sequences ORDER BY id")).toEqual([
      "resolved",
      "active",
    ]);
    expect(column("SELECT result FROM win_back_steps WHERE id = 'cus_1_wbs'")).toEqual([
      "cancelled",
    ]);
    expect(column("SELECT clicked_at FROM recovery_steps WHERE id = 'cus_1_sent'")).toEqual([
      PAST.getTime(),
    ]);
    expect(column("SELECT amount_cents FROM failed_payments WHERE id = 'cus_1_recovered'")).toEqual(
      [1000],
    );
  });

  it("an older failure delivered afterwards does not bring them back", async () => {
    await processConnectedWebhook(env, deleted(), NOW);
    const late = await processConnectedWebhook(
      env,
      event("evt_late", "invoice.payment_failed", {
        id: "in_late",
        amount_due: 1000,
        currency: "usd",
        customer: "cus_1",
        customer_email: EMAIL,
        customer_name: NAME,
        collection_method: "charge_automatically",
        next_payment_attempt: null,
      }),
      NOW,
    );
    expect(late).toEqual({ status: "ignored", reason: "customer_deleted" });
    expect(dump()).not.toContain(EMAIL);
  });

  it("a redelivery is a duplicate, and a customer Foxhound never met is no error", async () => {
    await processConnectedWebhook(env, deleted(), NOW);
    expect(await processConnectedWebhook(env, deleted(), NOW)).toEqual({ status: "duplicate" });
    const stranger = event("evt_x", "customer.deleted", { id: "cus_x", email: null, name: null });
    expect(await processConnectedWebhook(env, stranger, NOW)).toEqual({ status: "applied" });
  });
});
