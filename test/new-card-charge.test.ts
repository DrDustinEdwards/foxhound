import type Stripe from "stripe";
import { and, eq, like } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection, addFailedPayment } from "./helpers/seed";

// A card the customer newly saves is charged now, once, wherever they saved it.

type Card = { fingerprint: string; exp_month: number; exp_year: number };
const OLD: Card = { fingerprint: "fp_old", exp_month: 1, exp_year: 2030 };
const NEW: Card = { fingerprint: "fp_new", exp_month: 2, exp_year: 2031 };

const stripe = vi.hoisted(() => ({
  db: null as unknown,
  invoice: {} as Record<string, unknown>,
  customerDefault: "pm_new" as string | null,
  subscriptionDefault: null as string | null,
  subscriptionStatus: "past_due",
  cards: {} as Record<string, unknown>,
  charges: [] as { payment_method: string; payment_method_details: unknown }[],
  paid: [] as { invoiceId: string; params: unknown; key: string }[],
  payError: null as unknown,
  whilePaying: null as (() => Promise<void>) | null,
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => stripe.db,
}));
vi.mock("~/lib/money/execute", async () => ({
  executeMoneyWrite: (await import("./helpers/inmemory-db")).moneyWriteOn(() => stripe.db),
}));
vi.mock("~/lib/stripe/encryption", () => ({ decryptToken: async () => "sk_test_connected" }));
vi.mock("~/lib/stripe/client", () => ({
  getConnectedStripe: () => ({
    invoicePayments: {
      list: async function* () {
        if (stripe.charges.length > 0) yield { created: 1, payment: { payment_intent: "pi_1" } };
      },
    },
    charges: {
      list: async function* () {
        yield* stripe.charges;
      },
    },
    paymentIntents: { retrieve: async () => ({ latest_charge: stripe.charges.at(-1) ?? null }) },
    paymentMethods: { retrieve: async (id: string) => ({ id, card: stripe.cards[id] }) },
    subscriptions: {
      retrieve: async () => {
        if (stripe.subscriptionStatus === "unreadable") throw new Error("Stripe is down");
        return {
          status: stripe.subscriptionStatus,
          default_payment_method: stripe.subscriptionDefault,
        };
      },
    },
    customers: {
      retrieve: async () => ({
        invoice_settings: { default_payment_method: stripe.customerDefault },
      }),
    },
    invoices: {
      retrieve: async (id: string) => ({ id, ...stripe.invoice }),
      pay: async (invoiceId: string, params: unknown, opts: { idempotencyKey: string }) => {
        stripe.paid.push({ invoiceId, params, key: opts.idempotencyKey });
        await stripe.whilePaying?.();
        if (stripe.payError) throw stripe.payError;
        return { status: "paid" };
      },
    },
  }),
}));

const { processConnectedWebhook } = await import("~/lib/webhooks/process");
const { chargeNewCard } = await import("~/lib/cron/new-card");
const { runRecoveryTick } = await import("~/lib/cron/recovery-tick");
const schema = await import("~/db/schema");
const { STEP_CANCELLED } = await import("~/lib/recovery/step-state");

const ACCOUNT = "acc_1";
const CUSTOMER = "cus_1";
const DAY = 86_400_000;
const NOW = new Date();
type Payment = Partial<typeof schema.failedPayments.$inferInsert>;

const declinedOn = (id: string, card: Card) => ({
  payment_method: id,
  payment_method_details: { card },
});

async function seed(
  opts: { on?: boolean; everOn?: boolean; livemode?: boolean; payment?: Payment } = {},
) {
  const { sqlite, db } = createInMemoryDb();
  stripe.db = db;
  addAccount(sqlite, {
    id: ACCOUNT,
    liveSendsEnabled: opts.on ?? true,
    // On at some time before: a switch never yet on makes its steps wait (recovery-first-start.test.ts).
    recoveryStartedAt: opts.everOn === false ? null : NOW,
  });
  addConnection(sqlite, {
    accountId: ACCOUNT,
    id: "conn_1",
    stripeUserId: "acct_1",
    livemode: opts.livemode ?? true,
  });
  addFailedPayment(sqlite, {
    accountId: ACCOUNT,
    stripeConnectionId: "conn_1",
    stripeInvoiceId: "in_1",
    subscriptionId: "sub_1",
    detectedAt: NOW,
    ...opts.payment,
  });
  return db;
}
type Db = Awaited<ReturnType<typeof seed>>;

async function result(db: Db) {
  const steps = await db
    .select()
    .from(schema.recoverySteps)
    .where(eq(schema.recoverySteps.stepType, "retry_new_card"));
  expect(steps.length).toBeLessThanOrEqual(1);
  return steps[0]?.result;
}

/** The customer picks another default card, in Stripe's billing portal say. */
function defaultCardChanged(id = "evt_1", livemode = true): Stripe.Event {
  return {
    id,
    type: "customer.updated",
    account: "acct_1",
    livemode,
    data: {
      object: { id: CUSTOMER, invoice_settings: { default_payment_method: "pm_new" } },
      previous_attributes: { invoice_settings: { default_payment_method: "pm_old" } },
    },
  } as unknown as Stripe.Event;
}
const send = (event: Stripe.Event) => processConnectedWebhook({} as Env, event, NOW);

beforeEach(() => {
  stripe.invoice = {
    status: "open",
    attempt_count: 1,
    next_payment_attempt: null,
    collection_method: "charge_automatically",
    customer: CUSTOMER,
    parent: { subscription_details: { subscription: "sub_1" } },
  };
  stripe.customerDefault = "pm_new";
  stripe.subscriptionDefault = null;
  stripe.subscriptionStatus = "past_due";
  stripe.cards = { pm_old: OLD, pm_new: NEW };
  stripe.charges = [declinedOn("pm_old", OLD)];
  stripe.paid = [];
  stripe.payError = null;
});

describe("a newly saved card is charged", () => {
  it.each([
    ["with no retry step left", {}],
    ["after a fraud decline", { declineCategory: "fraud" }],
    ["after an unknown decline", { declineCategory: "unknown" }],
    ["after a revoked card", { declineCategory: "revoked" }],
    ["after an expired card", { declineCategory: "expired" }],
    ["after the network said not to retry the old one", { networkAdviceCode: "do_not_try_again" }],
    ["after the sequence ran out", { status: "failed_unrecovered", resolvedAt: NOW }],
  ] as [string, Payment][])("%s", async (_label, payment) => {
    const db = await seed({ payment });
    expect(await send(defaultCardChanged())).toEqual({ status: "applied" });
    expect(stripe.paid).toHaveLength(1);
    expect(stripe.paid[0]).toMatchObject({
      invoiceId: "in_1",
      params: { payment_method: "pm_new" },
    });
    expect(await result(db)).toBe("retry_succeeded");
  });

  it("while Stripe still has an attempt scheduled", async () => {
    stripe.invoice.next_payment_attempt = 1_900_000_000;
    const db = await seed();
    await send(defaultCardChanged());
    expect(await result(db)).toBe("retry_succeeded");
  });

  it("when no card was ever declined, because there was none", async () => {
    stripe.charges = [];
    const db = await seed({ payment: { declineCategory: "unknown" } });
    await send(defaultCardChanged());
    expect(await result(db)).toBe("retry_succeeded");
  });

  it("refreshed by Stripe's card updater", async () => {
    const db = await seed({ payment: { declineCategory: "expired" } });
    await send({
      ...defaultCardChanged(),
      type: "payment_method.automatically_updated",
      data: { object: { id: "pm_new", customer: CUSTOMER } },
    } as unknown as Stripe.Event);
    expect(await result(db)).toBe("retry_succeeded");
  });

  it("saved on the subscription itself, for that subscription only", async () => {
    stripe.subscriptionDefault = "pm_new";
    const changed = (subscription: string) =>
      ({
        ...defaultCardChanged(`evt_${subscription}`),
        type: "customer.subscription.updated",
        data: {
          object: { id: subscription, customer: CUSTOMER, default_payment_method: "pm_new" },
          previous_attributes: { default_payment_method: "pm_old" },
        },
      }) as unknown as Stripe.Event;
    const db = await seed();
    await send(changed("sub_other"));
    expect(stripe.paid).toEqual([]);
    await send(changed("sub_1"));
    expect(await result(db)).toBe("retry_succeeded");
  });
});

describe("exactly once", () => {
  it("the card page and the events its own save causes make one charge", async () => {
    await seed();
    const change = { customerId: CUSTOMER, paymentMethodId: "pm_new", subscriptionId: null };
    await Promise.all([
      chargeNewCard({} as Env, ACCOUNT, change, "fp_1"),
      send(defaultCardChanged("evt_1")),
      send(defaultCardChanged("evt_2")),
    ]);
    await chargeNewCard({} as Env, ACCOUNT, change, "fp_1");
    expect(stripe.paid).toHaveLength(1);
  });

  it("a card replaced while its charge is at Stripe still has that charge recorded", async () => {
    const db = await seed();
    stripe.whilePaying = async () => {
      stripe.whilePaying = null;
      stripe.cards.pm_newer = { ...NEW, fingerprint: "newer" };
      const change = { customerId: CUSTOMER, paymentMethodId: "pm_newer", subscriptionId: null };
      stripe.invoice.status = "paid";
      await chargeNewCard({} as Env, ACCOUNT, change, "fp_1");
    };
    await send(defaultCardChanged());
    const steps = await db.select().from(schema.recoverySteps);
    expect(steps.find((s) => s.paymentMethodId === "pm_new")!.result).toBe("retry_succeeded");
    expect(stripe.paid).toHaveLength(1);
  });

  it("a delivery that died before its charge is finished by the redelivery", async () => {
    const db = await seed({ payment: { status: "failed_unrecovered", resolvedAt: NOW } });
    // The first delivery claims the event and then cannot read the card.
    stripe.customerDefault = null;
    await send(defaultCardChanged());
    expect(stripe.paid).toHaveLength(0);
    stripe.customerDefault = "pm_new";
    await send(defaultCardChanged());
    expect(stripe.paid).toHaveLength(1);
    expect(await result(db)).toBe("retry_succeeded");
    // And a third changes nothing.
    await send(defaultCardChanged());
    expect(stripe.paid).toHaveLength(1);
  });

  it("a charge the worker never finished is run by the tick under the same key", async () => {
    const db = await seed({ payment: { status: "failed_unrecovered", resolvedAt: NOW } });
    stripe.payError = { type: "StripeIdempotencyError" };
    await send(defaultCardChanged());
    expect(await result(db)).toBeNull();
    stripe.payError = null;
    await runRecoveryTick({} as Env, { startWaiting: async () => 0 });
    expect(await result(db)).toBe("retry_succeeded");
    expect(stripe.paid[1]).toEqual(stripe.paid[0]);
  });

  it("its decline after the sequence ran out opens no second recovery", async () => {
    const db = await seed({ payment: { status: "failed_unrecovered", resolvedAt: NOW } });
    stripe.payError = { type: "StripeCardError", decline_code: "insufficient_funds" };
    await send(defaultCardChanged());
    const failed = {
      ...defaultCardChanged("evt_failed"),
      type: "invoice.payment_failed",
      created: Math.floor(Date.now() / 1000),
      data: { object: { id: "in_1", amount_due: 5_000, ...stripe.invoice } },
    } as unknown as Stripe.Event;
    expect(await send(failed)).toEqual({ status: "ignored", reason: "new_card_declined" });
    expect(await db.select().from(schema.failedPayments)).toHaveLength(1);
  });
});

describe("a card that is not charged", () => {
  it("one a later card replaced before its charge began", async () => {
    const db = await seed();
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementation((async (statements: never) => {
      const made = await batch(statements);
      await db.update(schema.recoverySteps).set({ result: STEP_CANCELLED });
      return made;
    }) as never);
    const change = { customerId: CUSTOMER, paymentMethodId: "pm_new", subscriptionId: null };
    expect(await chargeNewCard({} as Env, ACCOUNT, change)).toBe(0);
    expect(stripe.paid).toHaveLength(0);
  });

  it.each([
    ["a paid invoice", { status: "paid" }, {}],
    ["an invoice the customer pays by hand", { collection_method: "send_invoice" }, {}],
    ["a payment recovery was stopped for", {}, { status: "cancelled", resolvedAt: NOW }],
    ["one Stripe is still working on by itself", {}, { status: "stripe_retrying" }],
    [
      "one that ran out long ago",
      {},
      { status: "failed_unrecovered", resolvedAt: new Date(NOW.getTime() - 31 * DAY) },
    ],
    ["a hand-paid row", {}, { kind: "hand_paid_invoice" }],
  ] as [string, object, Payment][])("%s", async (_label, invoice, payment) => {
    Object.assign(stripe.invoice, invoice);
    await seed({ payment });
    await send(defaultCardChanged());
    expect(stripe.paid).toEqual([]);
  });

  it("a subscription that still has its own card", async () => {
    stripe.subscriptionDefault = "pm_old";
    const db = await seed();
    await send(defaultCardChanged());
    expect(stripe.paid).toEqual([]);
    expect(await result(db)).toBeUndefined();
  });

  it("the same card saved again after a decline no retry can fix", async () => {
    stripe.cards = { pm_new: OLD };
    const db = await seed({ payment: { declineCategory: "fraud" } });
    await send(defaultCardChanged());
    expect(stripe.paid).toEqual([]);
    expect(await result(db)).toBe("retry_skipped_card_unchanged");
  });

  it("another change to the customer", async () => {
    const event = defaultCardChanged();
    event.data.previous_attributes = { email: "old@example.com" };
    await seed();
    await send(event);
    expect(stripe.paid).toEqual([]);
  });
});

describe("a payment whose sequence ran out", () => {
  const ranOut: Payment = { status: "failed_unrecovered", resolvedAt: NOW };
  const onThePage = () =>
    chargeNewCard(
      {} as Env,
      ACCOUNT,
      { customerId: CUSTOMER, paymentMethodId: "pm_new", subscriptionId: null },
      "fp_1",
    );

  it.each(["active", "unpaid", "canceled"])(
    "is not charged because the customer changed a card, its subscription being %s",
    async (status) => {
      stripe.subscriptionStatus = status;
      const db = await seed({ payment: ranOut });
      await send(defaultCardChanged());
      expect(stripe.paid).toEqual([]);
      expect(await result(db)).toBeUndefined();
    },
  );

  it("is charged with no subscription only when the customer gave the card for it", async () => {
    stripe.invoice.parent = null;
    await seed({ payment: ranOut });
    await send(defaultCardChanged());
    expect(stripe.paid).toEqual([]);
    await onThePage();
    expect(stripe.paid).toHaveLength(1);
  });
});

describe("an invoice whose subscription ended is never charged", () => {
  const status = async (db: Db) => (await db.select().from(schema.failedPayments))[0].status;

  it.each(["canceled", "incomplete_expired"])("%s: a changed card", async (ended) => {
    stripe.subscriptionStatus = ended;
    const db = await seed();
    await send(defaultCardChanged());
    expect(stripe.paid).toEqual([]);
    expect(await result(db)).toBe("retry_skipped_subscription_ended");
    expect(await status(db)).toBe("cancelled");
  });

  it("the card page, a charge left waiting, and a planned retry", async () => {
    stripe.subscriptionStatus = "canceled";
    const db = await seed({ payment: { status: "failed_unrecovered", resolvedAt: NOW } });
    const change = { customerId: CUSTOMER, paymentMethodId: "pm_new", subscriptionId: null };
    await chargeNewCard({} as Env, ACCOUNT, change, "fp_1");
    expect(await result(db)).toBe("retry_skipped_subscription_ended");

    const due = await seed();
    await due.insert(schema.recoverySteps).values([
      {
        id: "due",
        failedPaymentId: "fp_1",
        accountId: ACCOUNT,
        stepType: "retry_new_card",
        paymentMethodId: "pm_new",
        scheduledAt: new Date(NOW.getTime() - DAY),
      },
      {
        id: "planned",
        failedPaymentId: "fp_1",
        accountId: ACCOUNT,
        stepType: "retry_day2",
        scheduledAt: new Date(NOW.getTime() - DAY / 2),
      },
    ]);
    await runRecoveryTick({} as Env, { startWaiting: async () => 0 });
    expect(await result(due)).toBe("retry_skipped_subscription_ended");
    expect(await status(due)).toBe("cancelled");
    expect(stripe.paid).toEqual([]);
  });

  it("nor is one whose subscription cannot be read", async () => {
    stripe.subscriptionStatus = "unreadable";
    const db = await seed();
    await db.insert(schema.recoverySteps).values({
      id: "planned",
      failedPaymentId: "fp_1",
      accountId: ACCOUNT,
      stepType: "retry_day2",
      scheduledAt: new Date(NOW.getTime() - DAY),
    });
    await runRecoveryTick({} as Env, { startWaiting: async () => 0 });
    expect(stripe.paid).toEqual([]);
  });
});

describe("the recovery switch covers charges", () => {
  async function dueRetry(db: Db) {
    await db.insert(schema.recoverySteps).values({
      id: "step_1",
      failedPaymentId: "fp_1",
      accountId: ACCOUNT,
      stepType: "retry_day2",
      scheduledAt: new Date(NOW.getTime() - DAY),
    });
    await runRecoveryTick({} as Env, { startWaiting: async () => 0 });
    const [step] = await db
      .select()
      .from(schema.recoverySteps)
      .where(eq(schema.recoverySteps.id, "step_1"));
    return step.result;
  }

  it("off: a due retry ends uncharged, and so does a new card", async () => {
    const db = await seed({ on: false });
    await send(defaultCardChanged());
    expect(await result(db)).toBe("retry_skipped_recovery_off");
    expect(await dueRetry(db)).toBe("retry_skipped_recovery_off");
    expect(stripe.paid).toEqual([]);
  });

  it("never yet on: a new card waits for it, and only the newest", async () => {
    const db = await seed({ on: false, everOn: false });
    await send(defaultCardChanged());
    stripe.customerDefault = "pm_newer";
    stripe.cards.pm_newer = { ...NEW, fingerprint: "newer" };
    const again = defaultCardChanged("evt_2");
    Object.assign(again.data.object, { invoice_settings: { default_payment_method: "pm_newer" } });
    await send(again);
    const waiting = async () =>
      (await db.select().from(schema.recoverySteps))
        .filter((s) => s.result === null)
        .map((s) => s.paymentMethodId);
    expect(await waiting()).toEqual(["pm_newer"]);
    // The first card once more.
    stripe.customerDefault = "pm_new";
    await send(defaultCardChanged("evt_3"));
    expect(await waiting()).toEqual(["pm_new"]);
    expect(stripe.paid).toEqual([]);
  });

  it("off with Stripe charges held: still ended, not kept for later", async () => {
    const db = await seed({ on: false });
    await db.update(schema.stripeConnections).set({ chargesEnabled: false });
    expect(await dueRetry(db)).toBe("retry_skipped_recovery_off");
  });

  it("a test connection retries whatever the switch says", async () => {
    const db = await seed({ on: false, livemode: false });
    expect(await dueRetry(db)).toBe("retry_succeeded");
  });
});

describe("one card is tried at most eight times on an invoice", () => {
  /** Stripe's attempts, and as many real charges, on the old card; then a scheduled retry comes due. */
  async function retryAfter(attempts: number, foxhoundCharges: number, card = "pm_old") {
    stripe.invoice.attempt_count = attempts;
    stripe.charges = Array.from({ length: attempts + foxhoundCharges }, () =>
      declinedOn("pm_old", OLD),
    );
    stripe.customerDefault = card;
    const db = await seed();
    const step = (id: string, done: boolean) => ({
      id,
      failedPaymentId: "fp_1",
      accountId: ACCOUNT,
      stepType: "retry_day2",
      scheduledAt: new Date(NOW.getTime() - DAY),
      executedAt: done ? NOW : null,
      result: done ? "retry_card_declined" : null,
    });
    for (let i = 0; i < foxhoundCharges; i += 1) {
      await db.insert(schema.recoverySteps).values(step(`done_${i}`, true));
    }
    await db.insert(schema.recoverySteps).values(step("due", false));
    await runRecoveryTick({} as Env, { startWaiting: async () => 0 });
    const [due] = await db
      .select()
      .from(schema.recoverySteps)
      .where(
        and(eq(schema.recoverySteps.id, "due"), like(schema.recoverySteps.stepType, "retry%")),
      );
    return due.result;
  }

  it("counts Stripe's attempts and Foxhound's together", async () => {
    expect(await retryAfter(6, 1)).toBe("retry_succeeded");
    expect(await retryAfter(6, 2)).toBe("retry_skipped_attempt_limit");
    expect(await retryAfter(8, 0)).toBe("retry_skipped_attempt_limit");
  });

  it("a new card starts from none", async () => {
    expect(await retryAfter(8, 0, "pm_new")).toBe("retry_succeeded");
  });
});
