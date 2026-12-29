import { eq, inArray } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection, addFailedPayment } from "./helpers/seed";

// A customer with several failed payments to one merchant gets one email that lists them all. Each payment keeps its
// own steps, and a click of that email is each payment's own billable signal.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  seen: new Set<string>(),
  sent: [] as { to: string; html: string; subject: string }[],
  failSends: false,
}));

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
// Stripe's word on each invoice, for the list's own check.
const invoices = vi.hoisted(() => ({ status: {} as Record<string, string> }));
vi.mock("~/lib/stripe/connection-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/stripe/connection-client")>()),
  reachConnection: async () => ({
    invoices: {
      retrieve: async (id: string) => {
        if (!invoices.status[id]) throw new Error("stripe is down");
        return { id, status: invoices.status[id] };
      },
    },
  }),
}));
// No model: every email is the step's own template.
vi.mock("~/lib/ai/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/ai/client")>()),
  askStructured: async () => {
    throw new Error("no model");
  },
}));

const schema = await import("~/db/schema");
const { runRecoveryTick } = await import("~/lib/cron/recovery-tick");
const { loadOwedAlsoDue } = await import("~/lib/cron/email-guard");
const { executeEmailStep } = await import("~/lib/engine/execute-step");
const { planRecoverySteps } = await import("~/lib/recovery/schedule");
const { recordClick, recordHoneypot, recordOpen } = await import("~/lib/engagement/record");
const { findAttributionSignals } = await import("~/lib/recovery/attribution");
const { withAlsoDue } = await import("~/lib/cron/due-together");
const { verifyEngagementToken } = await import("~/lib/engagement/token");
const { verifyCardUpdateToken } = await import("~/lib/card-update/token");
const { stepTookEffect } = await import("~/lib/recovery/step-state");

const ACCOUNT = "acct_1";
const DAY = 24 * 60 * 60 * 1000;
const BASE = "https://foxhoundapp.test";

const env = {
  ENCRYPTION_KEY: "ab".repeat(32),
  BETTER_AUTH_URL: BASE,
  EMAIL: {
    send: async (m: { to: string; html: string; subject: string }) => {
      if (harness.failSends) throw new Error("mail is down");
      harness.sent.push(m);
      return { id: `msg_${harness.sent.length}` };
    },
  },
} as unknown as Env;

let db: ReturnType<typeof createInMemoryDb>["db"];
let sqlite: ReturnType<typeof createInMemoryDb>["sqlite"];

beforeEach(async () => {
  ({ db, sqlite } = createInMemoryDb());
  harness.db = db;
  harness.seen = new Set();
  harness.sent = [];
  harness.failSends = false;
  addAccount(sqlite, { id: ACCOUNT, liveSendsEnabled: true });
  addConnection(sqlite, {
    id: "c1",
    accountId: ACCOUNT,
    stripeUserId: "acct_s",
    livemode: true,
  });
});

/** An expired card's payment (emails only on days 1, 3, 7, 14, 30) that failed `daysAgo`. */
async function owe(
  id: string,
  daysAgo: number,
  over: Partial<typeof schema.failedPayments.$inferInsert> = {},
) {
  const detectedAt = new Date(Date.now() - daysAgo * DAY);
  addFailedPayment(sqlite, {
    id,
    accountId: ACCOUNT,
    stripeConnectionId: "c1",
    customerEmail: "jane@example.com",
    amountCents: 1000,
    declineCategory: "expired",
    detectedAt,
    planName: `Plan ${id}`,
    ...over,
  });
  const steps = planRecoverySteps({
    failedPaymentId: id,
    accountId: ACCOUNT,
    declineCategory: "expired",
    detectedAt,
  }).filter((s) => s.stepType.startsWith("email_"));
  await db
    .insert(schema.recoverySteps)
    .values(steps.map((s) => ({ ...s, id: `${id}:${s.stepType}` })));
}

const tick = () =>
  runRecoveryTick(env, {
    checkGuards: async () => ({ tickEnabled: true, accountEligible: true }),
    holdEmail: async () => false,
    // Stripe is not asked here; the check against it is tested below.
    runEmail: (e, ctx) => executeEmailStep(e, ctx),
  });

const stepsOf = (id: string) =>
  db.select().from(schema.recoverySteps).where(eq(schema.recoverySteps.failedPaymentId, id));
const ran = async (id: string) => (await stepsOf(id)).filter((s) => s.executedAt !== null);

const clickLinks = async (html: string) => {
  const tokens = [...html.matchAll(/\/e\/c\/([A-Za-z0-9._-]+)/g)].map((m) => m[1]);
  return Promise.all([...new Set(tokens)].map((t) => verifyEngagementToken(env, t)));
};

describe("one email for everything due", () => {
  it("two payments due the same day: one email, both named, the total, and a record on each", async () => {
    await owe("a", 1.1);
    await owe("b", 1.05, { amountCents: 2500 });
    await tick();

    expect(harness.sent).toHaveLength(1);
    const { html } = harness.sent[0];
    expect(html).toContain("Plan a");
    expect(html).toContain("Plan b: $25.00");
    expect(html).toContain("$35.00 is due in total");

    const [own] = await ran("a");
    const [other] = await ran("b");
    expect(own).toMatchObject({ result: "email_sent", sentWithStepId: null });
    expect(other).toMatchObject({
      id: "b:email_day1",
      result: "email_covered",
      sentWithStepId: own.id,
    });
    // One email went out, so one is counted.
    expect([own, other].filter(stepTookEffect)).toHaveLength(1);
    // The kept copy does not name a payment that may be settled before it is used again.
    expect(own.aiBodyHtml).not.toContain("Plan b");
    // The rest of both sequences is still to come.
    expect((await stepsOf("b")).filter((s) => s.executedAt === null)).toHaveLength(4);

    await tick();
    expect(harness.sent).toHaveLength(1);
  });

  it("lists only what Stripe still says is owed, and nothing it could not read", async () => {
    await owe("a", 1.1);
    await owe("b", 1.05);
    await owe("c", 1.05);
    await owe("d", 1.05);
    invoices.status = { in_b: "open", in_c: "paid" };
    const listed = await loadOwedAlsoDue(
      env,
      { accountId: ACCOUNT, failedPaymentId: "a", customerEmail: "jane@example.com" },
      { stripeConnectionId: "c1", stripeCustomerId: "cus_1" },
      new Date(),
    );
    expect(listed.map((p) => p.failedPaymentId)).toEqual(["b"]);
  });

  it("a payment with no email of its own soon is listed, and keeps its schedule", async () => {
    await owe("old", 8);
    await db
      .update(schema.recoverySteps)
      .set({ executedAt: new Date(), result: "email_sent" })
      .where(eq(schema.recoverySteps.failedPaymentId, "old"));
    await db
      .update(schema.recoverySteps)
      .set({ executedAt: null, result: null })
      .where(eq(schema.recoverySteps.id, "old:email_day14"));
    await owe("new", 1.1);
    await tick();

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0].html).toContain("Plan old");
    const listed = (await stepsOf("old")).find((s) => s.stepType === "email_listed");
    expect(listed).toMatchObject({ result: "email_covered", sentWithStepId: "new:email_day1" });
    expect((await stepsOf("old")).find((s) => s.id === "old:email_day14")?.executedAt).toBeNull();
  });

  it("an email the merchant edited is sent, not covered", async () => {
    await owe("a", 1.1);
    await owe("b", 0.01);
    await db
      .update(schema.recoverySteps)
      .set({ customBody: "<p>Our own words.</p>" })
      .where(eq(schema.recoverySteps.id, "b:email_day1"));
    await tick();
    expect(harness.sent[0].html).toContain("Plan b");
    expect((await stepsOf("b")).find((s) => s.id === "b:email_day1")?.executedAt).toBeNull();
  });

  it.each([
    ["another customer's", { stripeCustomerId: "cus_2" }],
    ["one billed to another address", { customerEmail: "accounts@example.com" }],
    ["one whose authorization was revoked", { declineCategory: "revoked" as const }],
    ["a one-time payment", { kind: "payment" }],
    ["one already recovered", { status: "recovered" as const }],
  ])("%s payment is not listed", async (_label, over) => {
    await owe("a", 1.1);
    await owe("b", 0.01, over);
    await tick();
    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0].html).not.toContain("Plan b");
    expect(await ran("b")).toHaveLength(0);
  });

  it("a hand-paid invoice gets its own link, tracked as this email's click", async () => {
    await owe("a", 1.1);
    await owe("b", 0.01, { kind: "hand_paid_invoice" });
    await tick();
    const links = await clickLinks(harness.sent[0].html);
    expect(links.map((l) => l?.stepId)).toEqual(["a:email_day1", "a:email_day1"]);
    const opened = await Promise.all(
      links.map((l) => verifyCardUpdateToken(env, l!.url!.split("/p/")[1])),
    );
    expect(opened.map((t) => t?.failedPaymentId)).toEqual(["a", "b"]);
  });

  it("nothing is covered by an email that was not sent", async () => {
    await owe("a", 1.1);
    await owe("b", 0.01);
    harness.failSends = true;
    await tick();
    expect(await ran("b")).toHaveLength(0);

    harness.failSends = false;
    await db.update(schema.recoverySteps).set({ nextRetryAt: null });
    await tick();
    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0].html.match(/Plan b/g)).toHaveLength(1);
    expect(await ran("b")).toHaveLength(1);
  });

  it("nor by one to an address that opted out", async () => {
    await owe("a", 1.1);
    await owe("b", 0.01);
    await db
      .insert(schema.emailOptOuts)
      .values({ accountId: ACCOUNT, email: "jane@example.com", optedOutAt: new Date() });
    await tick();
    expect(harness.sent).toHaveLength(0);
    expect(await ran("b")).toHaveLength(0);
  });
});

describe("the click", () => {
  async function bothAsked() {
    await owe("a", 1.1);
    await owe("b", 0.01);
    await tick();
    // Long enough after the send that the click is a person's.
    await db
      .update(schema.recoverySteps)
      .set({ executedAt: new Date(Date.now() - 60 * 60 * 1000) })
      .where(inArray(schema.recoverySteps.result, ["email_covered", "email_sent"]));
    const [link] = await clickLinks(harness.sent[0].html);
    return link!;
  }
  const signal = async (id: string) =>
    findAttributionSignals(await stepsOf(id), new Date(Date.now() + 1000)).clickedEngagementId;

  it("is each listed payment's own billable signal, on its own step", async () => {
    const link = await bothAsked();
    await recordOpen(env, link, { automated: false });
    await recordClick(env, link, { automated: false });
    expect(await signal("a")).toBe("a:email_day1");
    expect(await signal("b")).toBe("b:email_day1");
    expect((await ran("b"))[0].openedAt).not.toBeNull();
  });

  it("bills neither when an automated client followed every link", async () => {
    const link = await bothAsked();
    await recordHoneypot(env, link);
    await recordClick(env, link, { automated: false });
    expect(await signal("a")).toBeNull();
    expect(await signal("b")).toBeNull();
  });
});

describe("withAlsoDue", () => {
  const line = (over = {}) => ({
    failedPaymentId: "b",
    invoiceId: "in_b",
    kind: "invoice",
    amountCents: 500,
    currency: "usd",
    purchase: "Tea <Club>",
    coversStepId: null,
    payUrl: null,
    ...over,
  });
  const lead = { amountCents: 1000, currency: "usd" };

  it("puts the list after the paragraph with the link, escaped", () => {
    const body = `<p>Hi</p><p><a href="${BASE}/e/c/tok">Update</a></p><p>Acme</p>`;
    const out = withAlsoDue(body, BASE, lead, [line()]);
    expect(out.indexOf("Tea &lt;Club&gt;: $5.00")).toBeGreaterThan(out.indexOf("/e/c/tok"));
    expect(out.indexOf("Tea &lt;Club&gt;")).toBeLessThan(out.indexOf("<p>Acme</p>"));
  });

  it("gives no total across currencies, and no name it cannot use", () => {
    const out = withAlsoDue("<p>Hi</p>", BASE, lead, [
      line({ currency: "eur", purchase: "https://x.test" }),
    ]);
    expect(out).toContain("A payment of €5.00");
    expect(out).not.toContain("in total");
    expect(out).not.toContain("x.test");
  });
});
