import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount } from "./helpers/seed";

// A won dispute whose cap could not be converted is skipped by billing until the pricing retry stores
// its fee, then billed at exactly that fee, never the flat fallback.

interface SentMessage {
  to: string;
  subject: string;
  text?: string;
}

const harness = vi.hoisted(() => ({
  db: null as unknown,
  seen: new Set<string>(),
  sent: [] as SentMessage[],
  failQuote: true,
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

vi.mock("~/lib/stripe/client", () => ({
  getStripe: () => ({
    rawRequest: async (_method: string, path: string, params: Record<string, unknown>) => {
      if (path !== "/v1/fx_quotes") throw new Error(`unexpected stripe call ${path}`);
      if (harness.failQuote) throw new Error("stripe unavailable");
      return {
        id: "fxq_late",
        rates: { [String(params["from_currencies[0]"])]: { exchange_rate: 1.2 } },
      };
    },
  }),
  getConnectedStripe: () => {
    throw new Error("connected stripe must not be used here");
  },
}));

const { runAccountBilling } = await import("~/lib/billing/run");
const { priceUnpricedDisputeFees } = await import("~/lib/disputes/fee-pricing.server");
const { getUnpricedBillableWins } = await import("~/db/billable");

const ACCOUNT = "acct_unpriced";
const RESOLVED = new Date("2026-09-10T12:00:00.000Z");
const OCT_RUN = new Date("2026-10-01T04:00:00.000Z");
const PRICED = new Date("2026-10-15T03:00:00.000Z");
const NOV_RUN = new Date("2026-11-01T04:00:00.000Z");

const env = {
  BETTER_AUTH_URL: "https://foxhoundapp.test",
  EMAIL: {
    send: async (m: SentMessage) => {
      harness.sent.push(m);
      return { id: `msg_${harness.sent.length}` };
    },
  },
} as unknown as Env;

let sqlite: Database.Database;

beforeEach(() => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  harness.seen = new Set();
  harness.sent = [];
  harness.failQuote = true;

  addAccount(sqlite, { id: ACCOUNT, notificationEmail: "ops@acme.test", liveSendsEnabled: true });
  // Won, Foxhound-submitted and approved, but the quote failed at resolution.
  sqlite
    .prepare(
      "INSERT INTO disputes (id, account_id, stripe_dispute_id, stripe_charge_id, amount_cents, currency, reason, status, state, submitted_at, resolved_at, resolved_fee_error, created_at) VALUES ('d1', ?, 'dp_1', 'ch_1', 1000000, 'gbp', 'fraudulent', 'won', 'resolved_won', 1000, ?, 'fx quote for usd->gbp failed: stripe unavailable', 1000)",
    )
    .run(ACCOUNT, RESOLVED.getTime());
  sqlite
    .prepare(
      "INSERT INTO dispute_approvals (id, dispute_id, account_id, evidence_version_hash, approved_at) VALUES ('a1', 'd1', ?, 'h1', 1000)",
    )
    .run(ACCOUNT);
});

function disputeLines() {
  return sqlite
    .prepare("SELECT amount_cents AS amount FROM billing_line_items WHERE dispute_id = 'd1'")
    .all();
}

describe("an unpriced won dispute is skipped until priced, then billed at the stored fee", () => {
  it("the retry takes a win that never failed ahead of an older one that did", async () => {
    sqlite
      .prepare(
        "INSERT INTO disputes (id, account_id, stripe_dispute_id, stripe_charge_id, amount_cents, currency, reason, status, state, submitted_at, resolved_at, created_at) VALUES ('d2', ?, 'dp_2', 'ch_2', 1000000, 'gbp', 'fraudulent', 'won', 'resolved_won', 1000, ?, 1000)",
      )
      .run(ACCOUNT, RESOLVED.getTime() + 1);
    sqlite
      .prepare(
        "INSERT INTO dispute_approvals (id, dispute_id, account_id, evidence_version_hash, approved_at) VALUES ('a2', 'd2', ?, 'h2', 1000)",
      )
      .run(ACCOUNT);
    const wins = await getUnpricedBillableWins(harness.db as never, PRICED.getTime(), 2);
    expect(wins.map((w) => w.id)).toEqual(["d2", "d1"]);
  });

  it("skips the win, retries pricing, tells the merchant, then bills exactly the stored fee", async () => {
    await runAccountBilling(env, { accountId: ACCOUNT, nowMs: OCT_RUN.getTime() });
    expect(disputeLines()).toEqual([]);

    const failed = await priceUnpricedDisputeFees(env, new Date(OCT_RUN.getTime() + 86_400_000));
    expect(failed).toMatchObject({ priced: 0, failed: 1 });
    expect(harness.sent).toEqual([]);

    harness.failQuote = false;
    const priced = await priceUnpricedDisputeFees(env, PRICED);
    expect(priced).toMatchObject({ priced: 1, failed: 0 });
    const row = sqlite
      .prepare(
        "SELECT resolved_fee_cents AS fee, resolved_fee_currency AS cur, resolved_fee_quote_id AS quote, resolved_fee_error AS err FROM disputes WHERE id = 'd1'",
      )
      .get();
    expect(row).toEqual({ fee: 60_000, cur: "gbp", quote: "fxq_late", err: null });
    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0].to).toBe("ops@acme.test");
    expect(harness.sent[0].text).toContain("Foxhound fee: £600.00");
    expect(harness.sent[0].text).toContain("This will be invoiced on 2026-11-01.");

    expect(await priceUnpricedDisputeFees(env, PRICED)).toMatchObject({ priced: 0, failed: 0 });
    expect(harness.sent).toHaveLength(1);

    await runAccountBilling(env, { accountId: ACCOUNT, nowMs: NOV_RUN.getTime() });
    expect(disputeLines()).toEqual([{ amount: 60_000 }]);
  });
});
