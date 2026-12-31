import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DAY_MS, HOUR_MS } from "~/lib/constants";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection, addFailedPayment } from "./helpers/seed";

// Failed payments wait, whole, until recovery is first turned on. Then they start from their first step, and the ones
// that are too old to chase do not start at all.

const harness = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

// Stripe, as one status per invoice or PaymentIntent; an invoice with none cannot be read.
const stripeStatus: Record<string, string> = {};
vi.mock("~/lib/stripe/connection-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/stripe/connection-client")>()),
  reachConnection: async () => ({
    invoices: {
      retrieve: async (id: string) => {
        if (!stripeStatus[id]) throw new Error("no such invoice");
        return { id, status: stripeStatus[id] };
      },
    },
    paymentIntents: { retrieve: async (id: string) => ({ id, status: "requires_payment_method" }) },
  }),
}));
// No customer paid a one-time payment another way.
vi.mock("~/lib/webhooks/one-time-reads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/webhooks/one-time-reads")>()),
  findSettlingPayment: async () => null,
}));

const { queryDueRecoverySteps, queryRunnableStep, toEmailContext } =
  await import("~/lib/cron/due-steps");
const { applyFeatureSettings } = await import("~/lib/settings/apply.server");
const { readStartCheck } = await import("~/lib/settings/start-check.server");
const { heldReason } = await import("~/lib/recovery/held-reason.server");
const { planRecoverySteps } = await import("~/lib/recovery/schedule");

const NOW = new Date("2026-12-20T12:00:00Z");
const day = (n: number) => NOW.getTime() + n * DAY_MS;
const env = {} as Env;

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];

beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  addAccount(sqlite, { id: "a" });
  addAccount(sqlite, { id: "b" });
});

/** A failed payment planned when Foxhound took it in, with the real schedule for a soft decline or a one-time payment. */
function failedPayment(
  id: string,
  opts: { failed: number; takenIn?: number; account?: string; kind?: string; status?: string },
) {
  const { failed, takenIn = failed, account = "a", kind = "invoice", status = "active" } = opts;
  addFailedPayment(sqlite, {
    id,
    accountId: account,
    stripeCustomerId: "cus",
    customerEmail: `${id}@example.com`,
    amountCents: 4900,
    status,
    detectedAt: new Date(day(failed)),
    kind,
  });
  if (status !== "active") return;
  const steps = planRecoverySteps({
    failedPaymentId: id,
    accountId: account,
    declineCategory: "soft",
    detectedAt: new Date(day(takenIn)),
    failedAt: new Date(day(failed)),
    kind,
  });
  for (const s of steps) {
    sqlite
      .prepare(
        "INSERT INTO recovery_steps (id, failed_payment_id, account_id, step_type, step_number, scheduled_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(`${id}:${s.stepType}`, id, account, s.stepType, s.stepNumber, s.scheduledAt.getTime());
  }
}

const connect = (over: { livemode?: boolean; stripeAccessToken?: null } = {}) =>
  addConnection(sqlite, { id: "c", accountId: "a", livemode: true, ...over });

const turn = (on: boolean, account = "a", at = NOW) => {
  vi.useFakeTimers({ toFake: ["Date"], now: at });
  return applyFeatureSettings(db, account, {
    winbackNotificationsEnabled: true,
    expiringCardNotificationsEnabled: true,
    liveSendsEnabled: on,
  }).finally(() => vi.useRealTimers());
};
const due = async (at = NOW) => (await queryDueRecoverySteps(env, at)).map((r) => r.stepId).sort();
const steps = (id: string) =>
  sqlite
    .prepare(
      "SELECT step_type AS type, scheduled_at AS at, result FROM recovery_steps WHERE failed_payment_id = ? ORDER BY step_number",
    )
    .all(id) as { type: string; at: number; result: string | null }[];
const status = (id: string) =>
  (sqlite.prepare("SELECT status FROM failed_payments WHERE id = ?").get(id) as { status: string })
    .status;

describe("before recovery is first turned on", () => {
  it("leaves due steps waiting, and only on accounts that never turned it on", async () => {
    failedPayment("mine", { failed: -5 });
    failedPayment("other", { failed: -1, account: "b" });
    sqlite.exec("UPDATE accounts SET recovery_started_at = 1 WHERE id = 'b'");
    expect(await due()).toEqual(["other:email_day1", "other:retry_early"]);
    // The step can still be read, so pressing Trigger says that recovery is off.
    expect(await queryRunnableStep(db, "a", "mine:retry_early")).not.toBeNull();
  });

  it("does not hold a test connection's steps", async () => {
    failedPayment("test", { failed: -1 });
    connect({ livemode: false, stripeAccessToken: null });
    sqlite.exec("UPDATE failed_payments SET stripe_connection_id = 'c'");
    expect(await due()).toContain("test:retry_early");
  });
});

describe("turning recovery on for the first time", () => {
  it("starts a waiting sequence from its first step, its days between steps unchanged", async () => {
    failedPayment("mine", { failed: -5 });
    failedPayment("other", { failed: -5, account: "b" });
    const before = steps("mine");
    const others = steps("other");
    await turn(true);
    const shift = NOW.getTime() - before[0].at;
    expect(steps("mine")).toEqual(before.map((s) => ({ ...s, at: s.at + shift })));
    expect(steps("other")).toEqual(others);
    expect(await due()).toEqual(["mine:retry_early"]);
  });

  it("shortens the plan of a payment that failed over a week ago", async () => {
    failedPayment("old", { failed: -20 });
    await turn(true);
    const kept = steps("old");
    expect(kept.map((s) => s.type)).toEqual([
      "retry_early",
      "email_day1",
      "retry_day2",
      "email_day3",
      "email_day7",
    ]);
    expect(kept[0].at).toBe(NOW.getTime());
  });

  it("never starts an invoice over 30 days old or a one-time payment over 7, and says why", async () => {
    failedPayment("invoice", { failed: -31, takenIn: -3 });
    failedPayment("once", { failed: -8, kind: "payment" });
    failedPayment("queued", { failed: -8, kind: "payment", status: "waiting" });
    failedPayment("fresh", { failed: -6, kind: "payment" });
    await turn(true);
    for (const id of ["invoice", "once", "queued"])
      expect(status(id), id).toBe("failed_unrecovered");
    expect(status("fresh")).toBe("active");
    expect(await due(new Date(day(60)))).toEqual([
      "fresh:email_day1",
      "fresh:email_day3",
      "fresh:email_day7",
    ]);
    expect(
      heldReason(
        { status: status("invoice"), kind: "invoice", customerEmail: "c@example.com" },
        steps("invoice").map((s) => ({ executedAt: null, result: s.result })),
        false,
      ),
    ).toMatch(/too old when you turned recovery on/);
  });

  it.each([
    ["already late", -20, null],
    ["due within four hours", -1, 2 * HOUR_MS],
  ])(
    "charges a card saved while the payment waited first, its plan %s",
    async (_, failed, dueIn) => {
      failedPayment("old", { failed });
      if (dueIn !== null)
        sqlite
          .prepare("UPDATE recovery_steps SET scheduled_at = scheduled_at + ?")
          .run(NOW.getTime() + dueIn - steps("old")[0].at);
      const before = steps("old");
      sqlite
        .prepare(
          "INSERT INTO recovery_steps (id, failed_payment_id, account_id, step_type, scheduled_at, payment_method_id) VALUES ('card', 'old', 'a', 'retry_new_card', ?, 'pm')",
        )
        .run(day(-1));
      stripeStatus.in_old = "open";
      connect();
      sqlite.exec("UPDATE failed_payments SET stripe_connection_id = 'c'");
      const { firstEmailAt } = await readStartCheck(env, db, "a", NOW);
      await turn(true);
      // The plan follows four hours later, so a declined card is not charged again at once.
      expect(await due()).toEqual(["card"]);
      const start = NOW.getTime() + 4 * HOUR_MS;
      const plan = steps("old").filter((s) => s.type !== "retry_new_card");
      expect([plan[0].at, plan[1].at]).toEqual([start, start + before[1].at - before[0].at]);
      expect(firstEmailAt!.getTime()).toBe(plan.find((s) => s.type.startsWith("email"))!.at);
    },
  );

  it("happens once: off and on again moves nothing, and steps due while off are not held", async () => {
    await turn(true);
    await turn(false);
    failedPayment("later", { failed: -5 });
    expect(await due()).toContain("later:retry_early");
    const before = steps("later");
    await turn(true);
    expect(steps("later")).toEqual(before);
  });

  it("counts an account that was on before the column existed as started", async () => {
    sqlite.exec("UPDATE accounts SET live_sends_enabled = 1 WHERE id = 'a'");
    await turn(false);
    failedPayment("later", { failed: -5 });
    expect(await due()).toContain("later:retry_early");
  });

  it("does nothing when saved with the switch still off", async () => {
    failedPayment("mine", { failed: -40 });
    const before = steps("mine");
    await turn(false);
    expect(steps("mine")).toEqual(before);
    expect(await due()).toEqual([]);
  });
});

describe("what /setup says turning it on will start", () => {
  beforeEach(() => {
    connect();
  });
  const taken = (id: string, failed: number, inStripe: string | null, status?: string) => {
    failedPayment(id, { failed, takenIn: Math.max(failed, -2), status });
    if (inStripe) stripeStatus[`in_${id}`] = inStripe;
    sqlite.exec("UPDATE failed_payments SET stripe_connection_id = 'c'");
  };

  it("is what then starts, at the times it gave, and names what is left out", async () => {
    taken("recent", -1, "open");
    taken("older", -20, "open");
    taken("paid", -3, "paid");
    taken("void", -3, "void");
    taken("unread", -3, null);
    taken("ancient", -45, "open");
    taken("retrying", -1, "open", "stripe_retrying");

    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    const check = await readStartCheck(env, db, "a", NOW).finally(() => vi.useRealTimers());
    expect(check.starting).toEqual({
      count: 2,
      totals: [{ currency: "usd", cents: 9800 }],
      emailOnly: 0,
    });
    expect(check.left.map((g) => [g.reason.split(".")[0], g.count])).toEqual([
      ["Already paid or void", 2],
      ["Stripe is still retrying", 1],
      ["Failed too long ago", 1],
    ]);
    // Not read in Stripe, so not left out: turning recovery on starts it too.
    expect(check.unchecked).toBe(
      "1 payment, $49.00: not checked in Stripe yet. It starts too, and is checked before its first email.",
    );
    // One email for a recent failure and one for an older one, with nobody named.
    expect(check.emails.map((e) => [Boolean(e.unpaidSince), e.customerName])).toEqual([
      [false, null],
      [true, null],
    ]);

    await turn(true);
    const pending = ["recent", "older"].flatMap(steps).filter((s) => s.result === null);
    const first = (kind: string) =>
      Math.min(...pending.filter((s) => s.type.startsWith(kind)).map((s) => s.at));
    expect(check.firstRetryAt?.getTime()).toBe(first("retry"));
    expect(check.firstEmailAt?.getTime()).toBe(first("email"));
    expect(status("ancient")).toBe("failed_unrecovered");
  });

  it("starts the next one-time payment when the one ahead of it is too old", async () => {
    taken("ahead", -9, "open");
    taken("next", -2, "open", "waiting");
    taken("last", -1, "open", "waiting");
    sqlite.exec("UPDATE failed_payments SET kind = 'payment', customer_email = 'c@example.com'");
    sqlite.exec("UPDATE accounts SET one_time_emails_enabled = 1");
    const check = await readStartCheck(env, db, "a", NOW);
    expect(check.starting).toMatchObject({ count: 1, emailOnly: 1 });
    expect(check.firstEmailAt!.getTime()).toBeGreaterThan(NOW.getTime());
    expect(check.left.map((g) => [g.reason, g.count])).toEqual([
      ["Waiting behind the same customer's other payment", 1],
      ["Failed too long ago", 1],
    ]);
  });

  it("never calls a payment too old while Stripe is still retrying it", async () => {
    taken("long", -40, "open", "stripe_retrying");
    const check = await readStartCheck(env, db, "a", NOW);
    expect(check.left.map((g) => g.reason.split(".")[0])).toEqual(["Stripe is still retrying"]);
  });
});

describe("a payment older than its email's words", () => {
  const planned = (failed: number) =>
    planRecoverySteps({
      failedPaymentId: "p",
      accountId: "a",
      declineCategory: "soft",
      detectedAt: NOW,
      failedAt: new Date(day(failed)),
    });

  it("gets a shorter plan when it is taken in late, and the full one otherwise", () => {
    expect(planned(-0.1)).toHaveLength(8);
    expect(
      planned(-25)
        .map((s) => s.stepType)
        .at(-1),
    ).toBe("email_day3");
  });

  it("is emailed with its date, never as recent", async () => {
    failedPayment("old", { failed: -20, takenIn: -2 });
    failedPayment("new", { failed: -2 });
    await turn(true);
    const at = new Date(NOW.getTime() + 30 * HOUR_MS);
    vi.useFakeTimers({ toFake: ["Date"], now: at });
    const rows = await queryDueRecoverySteps(env, at);
    const since = (id: string) => toEmailContext(rows.find((r) => r.stepId === id)!).unpaidSince;
    expect(since("old:email_day1")).toEqual(new Date(day(-20)));
    expect(since("new:email_day1")).toBeNull();
    vi.useRealTimers();
  });
});
