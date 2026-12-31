import {
  AI_SEARCH_BOTS,
  AI_TRAINING_BOTS,
  SEARCH_ENGINE_BOTS,
} from "@drdustinedwards/site-helpers/robots";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  billingInvoices,
  billingLineItems,
  engagementEvents,
  outcomes,
  recoveredPayments,
  recoverySteps,
} from "~/db/schema";
import { CLICK_SUSPECT_HONEYPOT, CLICK_SUSPECT_TOO_FAST } from "~/lib/email/constants";
import { AUTOMATED_AGENT_TOKENS, isAutomatedUserAgent } from "~/lib/engagement/agents";
import {
  findAttributionSignals,
  latestCleanClick,
  resolveAttribution,
} from "~/lib/recovery/attribution";

import { createInMemoryDb, inMemoryMoneyWriter } from "./helpers/inmemory-db";
import { addAccount, addFailedPayment } from "./helpers/seed";

// A click that feeds billing is a money write, so a fetch by anything that is not a person must not
// write one; the guard sits at the write and the redirect is identical either way.

const harness = vi.hoisted(() => ({ db: null as unknown, sqlite: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { recordClick, recordOpen, recordHoneypot } = await import("~/lib/engagement/record");
const { classifyEngagementRequest } = await import("~/lib/engagement/agents");
const { signEngagementToken } = await import("~/lib/engagement/token");
const { recordRecovery } = await import("~/lib/webhooks/recovery-write");
const clickRoute = await import("~/routes/utility/engagement-click");

const money = inMemoryMoneyWriter(() => harness.sqlite as never);
const ENV = {
  MONEY_WRITER: money.binding,
  ENCRYPTION_KEY: "a".repeat(64),
  BETTER_AUTH_URL: "https://foxhoundapp.test",
} as unknown as Env;

const ACCOUNT = "acct_sample";
const PAYMENT = "fp_sample";
const STEP = "step_sample";
const DEST = "https://merchant.example/invoice/123";
const SENT = new Date("2026-10-14T09:00:00.000Z");
const RECOVERED_AT = new Date("2026-10-15T09:00:00.000Z");
const HUMAN = { automated: false } as const;
const CLICK = { stepId: STEP, accountId: ACCOUNT, kind: "click", url: DEST } as const;
const OPEN = { stepId: STEP, accountId: ACCOUNT, kind: "open" } as const;

const HUMAN_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

const at = (minutes: number) => new Date(SENT.getTime() + minutes * 60_000);

async function seed(executedAt: Date | null = SENT) {
  const { db, sqlite } = createInMemoryDb();
  harness.db = db;
  harness.sqlite = sqlite;
  money.commits.length = 0;
  addAccount(sqlite, { id: ACCOUNT });
  addFailedPayment(sqlite, { id: PAYMENT, accountId: ACCOUNT, detectedAt: SENT });
  await db.insert(recoverySteps).values({
    id: STEP,
    failedPaymentId: PAYMENT,
    accountId: ACCOUNT,
    stepType: "email_day1",
    stepNumber: 1,
    scheduledAt: SENT,
    executedAt,
    result: "email_sent",
  });
  return db;
}

type TestDb = Awaited<ReturnType<typeof seed>>;

const step = async (db: TestDb) =>
  (await db.select().from(recoverySteps).where(eq(recoverySteps.id, STEP)))[0];

async function clickAt(when: Date, source: Parameters<typeof recordClick>[2] = HUMAN) {
  vi.useFakeTimers();
  vi.setSystemTime(when);
  return recordClick(ENV, CLICK, source);
}

async function attribution(db: TestDb, recoveredAt = RECOVERED_AT) {
  const steps = await db
    .select()
    .from(recoverySteps)
    .where(eq(recoverySteps.failedPaymentId, PAYMENT));
  return resolveAttribution(findAttributionSignals(steps, recoveredAt));
}

async function trapAt(when: Date) {
  vi.useFakeTimers();
  vi.setSystemTime(when);
  return recordHoneypot(ENV, { stepId: STEP, accountId: ACCOUNT, kind: "honeypot" });
}

/** The customer paid: the recovery the webhook would write. */
const pay = (recoveredAt: Date, failedPaymentId = PAYMENT) =>
  recordRecovery(
    { env: ENV, accountId: ACCOUNT, idempotencyKey: `paid:${failedPaymentId}` },
    { failedPaymentId, amountPaidCents: 5000, currency: "usd", recoveredAt, chargeFee: null },
  );

const ledger = async (db: TestDb) =>
  (await db.select().from(recoveredPayments).orderBy(recoveredPayments.failedPaymentId)).map(
    (r) => r.attributionKind,
  );

/** Runs `work` once, in the moment between the next money write's reads and its commit. */
function beforeNextCommit(work: () => Promise<unknown>) {
  const { get } = money.binding;
  const spy = vi.spyOn(money.binding, "get").mockImplementationOnce((partition) => {
    const stub = get(partition);
    return {
      ...stub,
      commit: async (request) => {
        spy.mockRestore();
        await work();
        return stub.commit(request);
      },
    };
  });
}

const request = (headers: Record<string, string>, method = "GET") =>
  new Request(`https://foxhoundapp.test/e/c/tok`, { method, headers });

const callClick = async (token: string, headers: Record<string, string>) =>
  (await clickRoute.loader({
    params: { token },
    request: new Request(`https://foxhoundapp.test/e/c/${token}`, { method: "GET", headers }),
    context: { get: () => ({ env: ENV, ctx: {} as ExecutionContext }) },
  } as never)) as Response;

afterEach(() => {
  vi.useRealTimers();
});

describe("which requests are automated", () => {
  it("the guard list names the AI and search fetchers and covers every robots.txt bot, but not a browser", () => {
    for (const named of ["gptbot", "claudebot", "perplexitybot", "googlebot", "bingbot", "ccbot"]) {
      expect(AUTOMATED_AGENT_TOKENS).toContain(named);
    }
    // robots.txt is who we want crawling; this is who must not write money data. A superset keeps
    // the two honest without welding them.
    for (const bot of [...SEARCH_ENGINE_BOTS, ...AI_SEARCH_BOTS, ...AI_TRAINING_BOTS]) {
      expect(isAutomatedUserAgent(bot), `${bot} may write engagement`).toBe(true);
    }
    expect(classifyEngagementRequest(request({ "user-agent": HUMAN_UA }), "click")).toEqual({
      automated: false,
    });
    for (const ua of [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0",
    ]) {
      expect(isAutomatedUserAgent(ua)).toBe(false);
    }
  });

  it("HEAD is not a click, and a prefetch is not a click on any of its header spellings", () => {
    expect(classifyEngagementRequest(request({ "user-agent": HUMAN_UA }, "HEAD"), "click")).toEqual(
      { automated: true, reason: "not_a_get" },
    );
    for (const [header, value] of [
      ["sec-purpose", "prefetch"],
      ["purpose", "prefetch"],
      ["x-moz", "prefetch"],
      ["x-purpose", "preview"],
    ]) {
      expect(
        classifyEngagementRequest(request({ "user-agent": HUMAN_UA, [header]: value }), "click"),
        `${header} not honored`,
      ).toEqual({ automated: true, reason: "prefetch" });
    }
  });

  it("a missing user agent fails closed for a click (it bills) and open for an open (it never does)", () => {
    expect(classifyEngagementRequest(request({}), "click")).toEqual({
      automated: true,
      reason: "no_user_agent",
    });
    expect(classifyEngagementRequest(request({}), "open")).toEqual({ automated: false });
    expect(classifyEngagementRequest(request({ "user-agent": "ClaudeBot/1.0" }), "open")).toEqual({
      automated: true,
      reason: "bot_user_agent",
    });
  });
});

describe("recording a click", () => {
  it("a bot fetch writes nothing and a human fetch writes the event and the stamp", async () => {
    const db = await seed();
    const bot = await recordClick(ENV, CLICK, { automated: true, reason: "bot_user_agent" });
    expect(bot).toEqual({ recorded: false, reason: "bot_user_agent" });
    expect(await db.select().from(engagementEvents)).toHaveLength(0);
    expect((await step(db)).clickedAt).toBeNull();

    expect(await clickAt(at(10))).toEqual({ recorded: true });
    const events = await db.select().from(engagementEvents);
    expect(events).toHaveLength(1);
    expect(events[0].idempotencyKey).toBe(`click:${STEP}`);
    expect((await step(db)).clickedAt?.getTime()).toBe(at(10).getTime());
  });

  it("the redirect is identical for a bot and a customer, and the bot's fetch still writes nothing", async () => {
    const db = await seed();
    const token = await signEngagementToken(ENV, { ...CLICK });

    const asBot = await callClick(token, { "user-agent": "ClaudeBot/1.0" });
    expect(await db.select().from(engagementEvents)).toHaveLength(0);
    expect((await step(db)).clickedAt).toBeNull();

    const asHuman = await callClick(token, { "user-agent": HUMAN_UA });
    expect(asBot.status).toBe(302);
    expect(asBot.status).toBe(asHuman.status);
    expect(asBot.headers.get("Location")).toBe(DEST);
    expect(asBot.headers.get("Location")).toBe(asHuman.headers.get("Location"));
    expect([...asBot.headers.keys()].sort()).toEqual([...asHuman.headers.keys()].sort());
    expect(await db.select().from(engagementEvents)).toHaveLength(1);
  });

  it("commits through the account's money Durable Object, one commit per click and one event row per step", async () => {
    const db = await seed();
    await clickAt(at(10));
    expect(money.commits).toHaveLength(1);
    const [commit] = money.commits;
    expect(commit.partition).toBe(ACCOUNT);
    expect(commit.statements.map((s) => s.sql.split(" ").slice(0, 3).join(" "))).toEqual([
      // The write's own key, in its batch.
      'insert into "money_write_keys"',
      'insert into "engagement_events"',
      'update "recovery_steps" set',
    ]);

    await clickAt(at(95));
    expect((await step(db)).emailClickedCount).toBe(2);
    expect(new Set(money.commits.map((c) => c.idempotencyKey)).size).toBe(2);
    const events = await db.select().from(engagementEvents);
    expect(events).toHaveLength(1);
    expect(events[0].occurredAt.getTime()).toBe(at(10).getTime());
  });

  it("a pay link is stored without its signed token, and any other destination is stored whole", async () => {
    for (const [url, stored] of [
      ["https://foxhoundapp.test/p/signed.token-value", "https://foxhoundapp.test/p"],
      ["https://foxhoundapp.test/p/signed.token-value?a=/p/b#c", "https://foxhoundapp.test/p"],
      [DEST, DEST],
    ]) {
      const db = await seed();
      await recordClick(ENV, { ...CLICK, url }, HUMAN);
      const [event] = await db.select().from(engagementEvents);
      expect(event.targetUrl).toBe(stored);
    }
  });

  it("a click on a step that does not exist is not reported recorded", async () => {
    const db = await seed();
    vi.useFakeTimers();
    vi.setSystemTime(at(10));
    const result = await recordClick(ENV, { ...CLICK, stepId: "step_missing" }, HUMAN);
    expect(result).toEqual({ recorded: false, reason: "unknown_step" });
    expect(await db.select().from(engagementEvents)).toHaveLength(0);
  });
});

describe("a suspect click never bills", () => {
  it("a click before executed_at is written is too fast", async () => {
    // Send first, claim second: a scanner can fetch the link in the seconds before the claim.
    const db = await seed(null);
    await clickAt(at(10));
    expect((await step(db)).clickSuspectReason).toBe(CLICK_SUSPECT_TOO_FAST);
    expect((await attribution(db)).kind).not.toBe("email_engaged");
  });

  it("a first click right after a honeypot fetch is marked too fast", async () => {
    const db = await seed();
    await recordHoneypot(ENV, { stepId: STEP, accountId: ACCOUNT, kind: "honeypot" });
    await clickAt(new Date(SENT.getTime() + 5_000));
    expect((await step(db)).clickSuspectReason).toBe(CLICK_SUSPECT_TOO_FAST);
  });

  it("a honeypot mark stays after a later click that would be too fast", async () => {
    const db = await seed();
    await clickAt(at(10));
    await recordHoneypot(ENV, { stepId: STEP, accountId: ACCOUNT, kind: "honeypot" });
    // A missing executed_at is the only way a click at minute twenty reads as too fast.
    await db.update(recoverySteps).set({ executedAt: null }).where(eq(recoverySteps.id, STEP));
    await clickAt(at(20));
    expect((await step(db)).clickSuspectReason).toBe(CLICK_SUSPECT_HONEYPOT);
    expect((await attribution(db)).kind).not.toBe("email_engaged");
  });
});

describe("a click and a fetch of the hidden link", () => {
  const DAY = 24 * 60;

  it.each<[string, Array<["click" | "trap", number]>, number, string | null, number | null]>([
    [
      "the trap two minutes before",
      [
        ["trap", 10],
        ["click", 12],
      ],
      DAY,
      "honeypot",
      null,
    ],
    [
      "the trap two minutes after",
      [
        ["click", 10],
        ["trap", 12],
      ],
      DAY,
      "honeypot",
      null,
    ],
    [
      "exactly five minutes apart",
      [
        ["click", 10],
        ["trap", 15],
      ],
      DAY,
      "honeypot",
      null,
    ],
    [
      "a trap long before",
      [
        ["trap", 10],
        ["click", 60],
      ],
      DAY,
      null,
      60,
    ],
    [
      "a trap long after",
      [
        ["click", 10],
        ["trap", 60],
      ],
      DAY,
      null,
      10,
    ],
    [
      "a scanner first, then a person",
      [
        ["trap", 0],
        ["click", 0.1],
        ["click", 60],
      ],
      DAY,
      "too_fast",
      60,
    ],
    [
      "a person first, then a scanner",
      [
        ["click", 10],
        ["click", 60],
        ["trap", 61],
        ["click", 62],
      ],
      DAY,
      null,
      10,
    ],
    [
      "day 1 and day 15, paid on day 16",
      [
        ["click", DAY],
        ["click", 15 * DAY],
      ],
      16 * DAY,
      null,
      15 * DAY,
    ],
  ])("%s", async (_label, visits, paidAt, reason, billedOn) => {
    const db = await seed();
    for (const [kind, minutes] of visits) {
      await (kind === "click" ? clickAt(at(minutes)) : trapAt(at(minutes)));
    }
    const row = await step(db);
    expect(row.clickSuspectReason).toBe(reason);
    // The ledger and the bill read the same click.
    expect(latestCleanClick(row)).toEqual(billedOn === null ? null : at(billedOn));
    expect(await attribution(db, at(paidAt))).toEqual(
      billedOn === null
        ? { kind: "stripe_baseline", ref: null }
        : { kind: "email_engaged", ref: STEP, clickedAt: at(billedOn) },
    );
  });

  it("a trap after the payment makes the recovery free, for every payment the email asked for", async () => {
    const db = await seed();
    addFailedPayment(harness.sqlite as never, { id: "fp_z", accountId: ACCOUNT, detectedAt: SENT });
    await db
      .insert(recoverySteps)
      .values({ ...(await step(db)), id: "z", failedPaymentId: "fp_z", sentWithStepId: STEP });
    await clickAt(at(10));
    await pay(at(11));
    await pay(at(11), "fp_z");
    expect(await ledger(db)).toEqual(["email_engaged", "email_engaged"]);

    await trapAt(at(13));
    expect(await ledger(db)).toEqual(["stripe_baseline", "stripe_baseline"]);
    const [recovery] = await db.select().from(recoveredPayments);
    expect(recovery).toMatchObject({
      attributionRef: null,
      attributedAt: null,
      recoveredByStepId: null,
      recoveryMethod: "stripe_baseline",
    });
    expect((await db.select().from(outcomes)).map((o) => o.outcome)).toEqual([
      "recovered_baseline",
      "recovered_baseline",
    ]);
  });

  it("the recovery falls to the clean click of another email when there is one", async () => {
    const db = await seed();
    await db
      .insert(recoverySteps)
      .values({ ...(await step(db)), id: "earlier", lastCleanClickAt: at(5) });
    await clickAt(at(20));
    await pay(at(21));
    await trapAt(at(22));
    const [recovery] = await db.select().from(recoveredPayments);
    expect(recovery).toMatchObject({ attributionKind: "email_engaged", attributionRef: "earlier" });
  });

  it("a click after the payment, and the scanner beside it, leave the click that earned the fee", async () => {
    const db = await seed();
    await clickAt(at(10));
    await clickAt(at(60));
    await pay(at(61));
    await clickAt(at(300));
    await trapAt(at(301));
    expect(await ledger(db)).toEqual(["email_engaged"]);
    expect(latestCleanClick(await step(db))).toEqual(at(60));
  });

  it("an invoiced recovery keeps its attribution, and is logged", async () => {
    const db = await seed();
    await clickAt(at(10));
    await pay(at(11));
    const [{ id }] = await db.select().from(recoveredPayments);
    await db.insert(billingInvoices).values({
      id: "inv",
      accountId: ACCOUNT,
      periodStart: SENT,
      periodEnd: SENT,
      currency: "usd",
      totalCents: 980,
      status: "open",
      idempotencyKey: "inv",
      createdAt: SENT,
    });
    await db.insert(billingLineItems).values({
      invoiceId: "inv",
      accountId: ACCOUNT,
      type: "recovery_fee",
      currency: "usd",
      amountCents: 980,
      feeCents: 980,
      recoveredPaymentId: id,
      description: "fee",
      createdAt: SENT,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await trapAt(at(12));
    expect(await ledger(db)).toEqual(["email_engaged"]);
    expect((await db.select().from(outcomes))[0].outcome).toBe("recovered_attributed");
    expect(JSON.stringify(warn.mock.calls)).toContain("recovery_click_suspect_after_invoice");
    warn.mockRestore();
  });

  it("a payment recorded while the trap is being written is not missed", async () => {
    const db = await seed();
    await clickAt(at(10));
    beforeNextCommit(() => pay(at(11)));
    await trapAt(at(12));
    expect(await ledger(db)).toEqual(["stripe_baseline"]);
    expect((await step(db)).clickSuspectReason).toBe(CLICK_SUSPECT_HONEYPOT);
  });

  it("a payment attributed just before the trap is refused, and is free when it is delivered again", async () => {
    const db = await seed();
    await clickAt(at(10));
    beforeNextCommit(() => trapAt(at(12)));
    await expect(pay(at(11))).rejects.toThrow(/NOT NULL/);
    expect(await ledger(db)).toEqual([]);
    await pay(at(11));
    expect(await ledger(db)).toEqual(["stripe_baseline"]);
  });
});

describe("recording an open", () => {
  it("the first open stamps count, opened_at and floored minutes to open", async () => {
    vi.useFakeTimers();
    const db = await seed();
    const first = new Date(SENT.getTime() + 125 * 60_000 + 59_000);
    vi.setSystemTime(first);

    expect(await recordOpen(ENV, OPEN, HUMAN)).toEqual({ recorded: true });
    const row = await step(db);
    expect(row.emailOpenedCount).toBe(1);
    expect(row.openedAt?.getTime()).toBe(first.getTime());
    expect(row.timeToOpenMinutes).toBe(125);
  });

  it("an automated open writes nothing: no count, no stamp, no event", async () => {
    vi.useFakeTimers();
    const db = await seed();
    vi.setSystemTime(at(60));
    const result = await recordOpen(ENV, OPEN, { automated: true, reason: "bot_user_agent" });
    expect(result).toEqual({ recorded: false, reason: "bot_user_agent" });
    const row = await step(db);
    expect(row.emailOpenedCount).toBeNull();
    expect(row.openedAt).toBeNull();
    expect(await db.select().from(engagementEvents)).toHaveLength(0);
  });
});
