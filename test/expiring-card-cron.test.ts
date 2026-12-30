import type Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { expiringCardAlerts } from "~/db/schema";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection } from "./helpers/seed";

// The expiring-card alert cron: scan, then send. Sends are read from email_sends or the sent message,
// claims from alert_sent_at, and the outcome from the outcomes table.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  sent: [] as {
    from: { email: string; name: string };
    to: string;
    subject: string;
    html: string;
    headers?: unknown;
  }[],
  subscriptions: [] as unknown[],
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

// recordOutcome routes through the money-write DO; run the batch against the harness database instead.
vi.mock("~/lib/money/execute", async () => ({
  executeMoneyWrite: (await import("./helpers/inmemory-db")).moneyWriteOn(() => harness.db),
}));

vi.mock("~/lib/stripe/encryption", () => ({
  decryptToken: async (_e: unknown, c: string) => `plain:${c}`,
}));

vi.mock("~/lib/stripe/client", () => ({
  getConnectedStripe: () => ({
    subscriptions: {
      list: () => ({
        async *[Symbol.asyncIterator]() {
          for (const s of harness.subscriptions) yield s;
        },
      }),
    },
  }),
}));

const {
  runExpiringCards,
  scanExpiringCards,
  sendExpiringCardAlerts,
  EXPIRING_CARD_SCAN_SOFT_LIMIT,
} = await import("~/lib/cron/expiring-cards");

const ACCOUNT = "acct_1";
const NOW = new Date("2026-11-01T00:00:00Z");

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];

const env = {
  ENCRYPTION_KEY: "ab".repeat(32),
  BETTER_AUTH_URL: "https://foxhoundapp.test",
  EMAIL: {
    send: async (m: {
      from: { email: string; name: string };
      to: string;
      subject: string;
      html: string;
      headers?: unknown;
    }) => {
      harness.sent.push(m);
      return { id: "msg_1" };
    },
  },
} as unknown as Env;

beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  harness.sent = [];
  harness.subscriptions = [];
});

function seedAccount(opts: { enabled?: boolean | null; senderName?: string | null } = {}): void {
  addAccount(sqlite, {
    expiringCardNotificationsEnabled: opts.enabled,
    liveSendsEnabled: true,
  });
  addConnection(sqlite, {
    id: "c1",
    stripeAccessToken: "cipher",
    senderName: opts.senderName === undefined ? "Acme Billing" : opts.senderName,
  });
}

/** An unsent November 2026 alert for cus_1. */
function seedCandidate(values: Partial<typeof expiringCardAlerts.$inferInsert> = {}): void {
  drizzle(sqlite)
    .insert(expiringCardAlerts)
    .values({
      id: "al_1",
      accountId: ACCOUNT,
      stripeConnectionId: "c1",
      stripeCustomerId: "cus_1",
      customerEmail: "buyer@acme.test",
      customerName: "Jane Buyer",
      cardBrand: "visa",
      cardLast4: "4242",
      expiresMonth: 11,
      expiresYear: 2026,
      createdAt: new Date(1000),
      ...values,
    })
    .run();
}

function subscription(
  expMonth: number,
  expYear: number,
  customerId = "cus_1",
  email: string | null = "buyer@acme.test",
) {
  return {
    id: `sub_${customerId}`,
    customer: { id: customerId, email, name: "Jane Buyer" },
    default_payment_method: {
      card: { exp_month: expMonth, exp_year: expYear, brand: "visa", last4: "4242" },
    },
  };
}

function alertRows() {
  return sqlite
    .prepare(
      "SELECT id, stripe_customer_id AS customer, expires_month AS m, expires_year AS y, alert_sent_at AS sentAt FROM expiring_card_alerts ORDER BY expires_month, stripe_customer_id",
    )
    .all() as { id: string; customer: string; m: number; y: number; sentAt: number | null }[];
}

function sendRows() {
  return sqlite
    .prepare("SELECT status, template, error FROM email_sends WHERE account_id = ?")
    .all(ACCOUNT) as { status: string; template: string | null; error: string | null }[];
}

function outcomeRows() {
  return sqlite
    .prepare(
      "SELECT event_type AS eventType, outcome, event_data AS eventData FROM outcomes WHERE account_id = ?",
    )
    .all(ACCOUNT) as { eventType: string; outcome: string | null; eventData: string | null }[];
}

describe("the band guard", () => {
  it("the scan records only the cards inside the band", async () => {
    seedAccount();
    harness.subscriptions = [
      subscription(11, 2026, "cus_in"),
      subscription(1, 2027, "cus_far"),
      subscription(10, 2026, "cus_expired"),
    ];

    const result = await scanExpiringCards(env, NOW);

    expect(result.scanned).toBe(3);
    expect(result.recorded).toBe(1);
    expect(alertRows().map((r) => r.customer)).toEqual(["cus_in"]);
  });
});

describe("the scan is deduped by the database", () => {
  it("a second scan records nothing new for the same card-month", async () => {
    seedAccount();
    harness.subscriptions = [subscription(11, 2026)];

    const first = await scanExpiringCards(env, NOW);
    const second = await scanExpiringCards(env, NOW);

    expect(first.recorded).toBe(1);
    expect(alertRows()).toHaveLength(1);
    expect(second.recorded).toBe(1);
    expect(alertRows()).toHaveLength(1);
  });

  it("the scan paginates past the first page", async () => {
    seedAccount();
    harness.subscriptions = Array.from({ length: 250 }, (_, i) =>
      subscription(11, 2026, `cus_${i}`, `b${i}@acme.test`),
    );

    const result = await scanExpiringCards(env, NOW);

    expect(result.scanned).toBe(250);
    expect(alertRows()).toHaveLength(250);
    expect(result.overLimit).toEqual([]);
  });

  it("crossing the soft ceiling is REPORTED, not hidden", async () => {
    seedAccount();
    harness.subscriptions = Array.from({ length: EXPIRING_CARD_SCAN_SOFT_LIMIT + 10 }, (_, i) =>
      subscription(11, 2026, `cus_${i}`, `b${i}@acme.test`),
    );

    const result = await scanExpiringCards(env, NOW);

    expect(result.scanned).toBe(EXPIRING_CARD_SCAN_SOFT_LIMIT);
    expect(result.overLimit).toEqual([ACCOUNT]);
  });
});

describe("the send", () => {
  it.each([
    ["Foxhound's page", null, "https://foxhoundapp.test/p/"],
    [
      "the merchant's own page when they set one",
      "https://acme.example/billing",
      "https://acme.example/billing",
    ],
  ])("links %s", async (_label, page, link) => {
    seedAccount({ enabled: null });
    sqlite.prepare("UPDATE stripe_connections SET update_page_url = ?").run(page);
    seedCandidate();

    await sendExpiringCardAlerts(env, NOW);

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0].html).toContain(`href="${link}`);
    expect(harness.sent[0].html.includes("/p/")).toBe(page === null);
  });

  it("speaks for the connection whose customer it is, and waits while that one is disconnected", async () => {
    seedAccount({ enabled: null });
    sqlite.prepare("UPDATE stripe_connections SET livemode = 0").run();
    addConnection(sqlite, {
      id: "c2",
      stripeUserId: "acct_second",
      stripeAccessToken: "cipher",
      senderName: "Second Store",
      isPrimary: false,
    });
    seedCandidate({ stripeConnectionId: "c2" });

    await sendExpiringCardAlerts(env, NOW);
    expect(harness.sent.map((m) => m.from.name)).toEqual(["Second Store"]);

    seedCandidate({ id: "al_2", stripeCustomerId: "cus_2", stripeConnectionId: "c2" });
    sqlite.prepare("UPDATE stripe_connections SET disconnected_at = 5 WHERE id = 'c2'").run();
    await sendExpiringCardAlerts(env, NOW);
    expect(harness.sent).toHaveLength(1);
  });

  it("the outcome is recorded on a send", async () => {
    seedAccount({ enabled: null });
    seedCandidate();

    await sendExpiringCardAlerts(env, NOW);

    const outcomes = outcomeRows();
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].eventType).toBe("expiring_card_alert_sent");
    expect(outcomes[0].outcome).toBe("sent");
    expect(String(outcomes[0].eventData)).toContain("2026");
  });
});

describe("a send that died before its claim", () => {
  it("is claimed on the next run as a duplicate, not mailed again or tried forever", async () => {
    seedAccount({ enabled: null });
    seedCandidate();
    await sendExpiringCardAlerts(env, NOW);
    sqlite.prepare("UPDATE expiring_card_alerts SET alert_sent_at = NULL").run();

    await sendExpiringCardAlerts(env, NOW);

    expect(harness.sent).toHaveLength(1);
    expect(alertRows()[0].sentAt).not.toBeNull();
  });
});

describe("every refusal, and none of them records an outcome", () => {
  it("a suppressed address sends nothing and is stamped", async () => {
    seedAccount({ enabled: null });
    seedCandidate();
    sqlite
      .prepare(
        "INSERT INTO email_suppressions (id, email, token, suppressed_at) VALUES ('s1', 'buyer@acme.test', 'tok', 2000)",
      )
      .run();

    const result = await sendExpiringCardAlerts(env, NOW);

    expect(result.sent).toBe(0);
    expect(harness.sent).toHaveLength(0);
    expect(alertRows()[0].sentAt).not.toBeNull();
    expect(outcomeRows()).toEqual([]);
  });

  it("a send failure leaves the candidate unsent so tomorrow retries", async () => {
    seedAccount({ enabled: null });
    seedCandidate();
    const failing = {
      ...env,
      EMAIL: {
        send: async () => {
          throw new Error("provider exploded");
        },
      },
    } as unknown as Env;

    const result = await sendExpiringCardAlerts(failing, NOW);

    expect(result.sent).toBe(0);
    expect(alertRows()[0].sentAt).toBeNull();
    // The claim row is written before the provider call and stays pending: a refusal cannot be told from a lost acceptance.
    expect(sendRows()[0].status).toBe("pending");
    expect(sendRows()[0].error).toBeTruthy();
    expect(outcomeRows()).toEqual([]);
  });
});

describe("the cron", () => {
  it("one run does both passes", async () => {
    seedAccount({ enabled: null });
    harness.subscriptions = [subscription(11, 2026)];

    const result = await runExpiringCards(env, NOW);

    expect(result.scan.recorded).toBe(1);
    expect(result.send.sent).toBe(1);
    expect(harness.sent).toHaveLength(1);
  });
});

describe("the claim and the fallbacks, each reached alone", () => {
  it("the claim is conditional: an unstamped alert is taken once, a stamped one is never re-stamped", async () => {
    // Reached directly: inside the send pass the query already excludes sent candidates.
    seedAccount({ enabled: null });
    seedCandidate();
    const { claimSent } = await import("~/lib/cron/expiring-cards");
    expect(await claimSent(db, "al_1", NOW)).toBe(true);
    expect(await claimSent(db, "al_1", new Date(NOW.getTime() + 1000))).toBe(false);
    const row = sqlite
      .prepare("SELECT alert_sent_at AS s FROM expiring_card_alerts WHERE id = 'al_1'")
      .get() as { s: number };
    expect(row.s).toBe(NOW.getTime());
  });

  it("fallbacks fill every absent field", async () => {
    seedAccount({ enabled: null, senderName: null });
    seedCandidate({
      customerName: null,
      cardBrand: null,
      cardLast4: null,
      expiresMonth: 3,
      expiresYear: 2027,
    });

    await sendExpiringCardAlerts(env, new Date("2027-02-15T00:00:00Z"));

    expect(harness.sent[0].subject).toBe(
      "Action required: Your Card card ending in **** is expiring",
    );
    const text = (harness.sent[0] as { text?: string }).text ?? "";
    expect(harness.sent[0].html).toContain("Hi there,");
    expect(text).toContain("Hi there,");
    expect(text).toContain("your Card card ending in **** is expiring on 03/2027.");
    // No sender name set: the account's name signs it, never "Support".
    expect(text).toContain("Thanks,\n\nAcme");
    expect(harness.sent[0].from.name).toBe("Acme");
  });
});
