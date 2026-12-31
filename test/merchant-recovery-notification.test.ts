import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { recoveredPayments } from "~/db/schema";
import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addFailedPayment } from "./helpers/seed";

// When the merchant's recovery notice is not sent. What it says when it is: merchant-journey and email-shell.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  sent: [] as {
    from: { email: string; name: string };
    to: string;
    subject: string;
    html: string;
    headers?: unknown;
  }[],
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { sendRecoveryNotification } = await import("~/lib/recovery/merchant-notification.server");
const { LIVE_SENDS_DISABLED_ERROR } = await import("~/lib/email/dispatch");

const ACCOUNT = "acct_1";
const FP = "fp_1";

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
});

function seed(account: Parameters<typeof addAccount>[1] = {}): void {
  addAccount(sqlite, {
    id: ACCOUNT,
    notificationEmail: "ops@acme.test",
    liveSendsEnabled: true,
    ...account,
  });
  addFailedPayment(sqlite, { id: FP, accountId: ACCOUNT, status: "recovered" });
}

function sendRows() {
  return sqlite
    .prepare("SELECT status, template, error FROM email_sends WHERE account_id = ?")
    .all(ACCOUNT) as { status: string; template: string | null; error: string | null }[];
}

describe("the toggle and the recipient gate the send", () => {
  it.each([
    ["a FALSE toggle", { recoveryNotificationsEnabled: false }, "disabled"],
    ["no notification email, with no owner fallback,", { notificationEmail: null }, "no_recipient"],
  ] as const)("%s sends nothing and logs nothing", async (_label, account, reason) => {
    seed(account);
    const result = await sendRecoveryNotification(env, { accountId: ACCOUNT, failedPaymentId: FP });
    expect(result).toEqual({ kind: "skipped", reason });
    expect(harness.sent).toHaveLength(0);
    expect(sendRows()).toHaveLength(0);
  });
});

describe("what the notice says", () => {
  it.each([
    ["foxhound_retry", "Foxhound recovered it automatically after a soft decline."],
    ["stripe_baseline", "The payment went through after a soft decline."],
  ] as const)("a %s recovery: the amount paid, and only the credit due", async (kind, words) => {
    seed();
    await db.insert(recoveredPayments).values({
      accountId: ACCOUNT,
      failedPaymentId: FP,
      recoveredAt: new Date(),
      amountCents: 1234,
      currency: "eur",
      recoveryMethod: kind,
      attributionKind: kind,
    });
    await sendRecoveryNotification(env, { accountId: ACCOUNT, failedPaymentId: FP });
    expect(harness.sent[0].subject).toContain("€12.34");
    expect(harness.sent[0].html).toContain(words);
  });
});

describe("an account without live sends", () => {
  it("an account without live sends is blocked, and the block is logged", async () => {
    seed({ liveSendsEnabled: false });

    const result = await sendRecoveryNotification(env, { accountId: ACCOUNT, failedPaymentId: FP });

    expect(result.kind === "sent" && result.result.status).toBe("blocked");
    expect(harness.sent).toHaveLength(0);
    const rows = sendRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("blocked");
    expect(rows[0].error).toBe(LIVE_SENDS_DISABLED_ERROR);
  });
});

describe("scoping and failure", () => {
  it("a payment on ANOTHER account is not found, so the read is account-scoped", async () => {
    seed();
    addAccount(sqlite, { id: "acct_other", notificationEmail: "them@other.test" });

    const result = await sendRecoveryNotification(env, {
      accountId: "acct_other",
      failedPaymentId: FP,
    });

    expect(result).toEqual({ kind: "skipped", reason: "not_found" });
    expect(harness.sent).toHaveLength(0);
  });

  it("a DATABASE failure is caught and named, never thrown at the webhook", async () => {
    harness.db = {
      select() {
        throw new Error("d1 exploded");
      },
    };

    const result = await sendRecoveryNotification(env, {
      accountId: ACCOUNT,
      failedPaymentId: FP,
    });

    expect(result.kind).toBe("error");
    expect(result.kind === "error" && result.message).toBe("d1 exploded");
  });
});
