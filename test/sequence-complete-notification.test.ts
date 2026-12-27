import type Database from "better-sqlite3";
import { escapeHtml } from "@dustinedwards/site-runtime/html";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { addAccount, addFailedPayment } from "./helpers/seed";
import { createInMemoryDb } from "./helpers/inmemory-db";

// The sequence-complete notification: toggle, recipient, tenant scoping, escaping and failure isolation.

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

const { sendSequenceCompleteNotification } =
  await import("~/lib/recovery/sequence-complete-notification.server");

const ACCOUNT = "acct_1";
const FP = "fp_1";

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];

const env = {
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

function seedAccount(opts: { notificationEmail?: string | null; enabled?: boolean | null }): void {
  addAccount(sqlite, {
    id: ACCOUNT,
    notificationEmail:
      opts.notificationEmail === undefined ? "ops@acme.test" : opts.notificationEmail,
    sequenceCompleteNotificationsEnabled: opts.enabled ?? null,
    liveSendsEnabled: true,
  });
}

function seedPayment(customerName = "Jane Buyer"): void {
  addFailedPayment(sqlite, { id: FP, accountId: ACCOUNT, customerName, amountCents: 9900 });
}

function sendRows() {
  return sqlite
    .prepare("SELECT status, template, error FROM email_sends WHERE account_id = ?")
    .all(ACCOUNT) as { status: string; template: string | null; error: string | null }[];
}

describe("the toggle and the recipient", () => {
  it.each([
    ["a disabled toggle", { enabled: false }, "disabled"],
    ["no notification email", { notificationEmail: null, enabled: null }, "no_recipient"],
  ] as const)("%s sends nothing", async (_label, account, reason) => {
    seedAccount(account);
    seedPayment();
    const result = await sendSequenceCompleteNotification(env, {
      accountId: ACCOUNT,
      failedPaymentId: FP,
    });
    expect(result).toEqual({ kind: "skipped", reason });
    expect(harness.sent).toHaveLength(0);
    expect(sendRows()).toHaveLength(0);
  });

  it("a payment on another account is not found", async () => {
    seedAccount({ enabled: null });
    seedPayment();
    addAccount(sqlite, { id: "acct_other", notificationEmail: "them@o.test" });
    const result = await sendSequenceCompleteNotification(env, {
      accountId: "acct_other",
      failedPaymentId: FP,
    });
    expect(result).toEqual({ kind: "skipped", reason: "not_found" });
  });
});

describe("escaping and send failure", () => {
  it("a customer name is shown as written, never read as markup", async () => {
    seedAccount({});
    seedPayment("Tom & Jerry <Co>");
    const out = await sendSequenceCompleteNotification(env, {
      accountId: ACCOUNT,
      failedPaymentId: FP,
    });
    expect(out.kind).toBe("sent");
    const m = harness.sent[0] as { html: string; subject: string; text?: string };
    expect(m.html).toContain(escapeHtml("Tom & Jerry <Co>"));
    expect(m.html).not.toContain("<Co>");
  });

  it("a database failure is caught and named, never thrown at the tick", async () => {
    harness.db = {
      select() {
        throw new Error("d1 exploded");
      },
    };
    const result = await sendSequenceCompleteNotification(env, {
      accountId: ACCOUNT,
      failedPaymentId: FP,
    });
    expect(result.kind).toBe("error");
    expect(result.kind === "error" && result.message).toBe("d1 exploded");
  });
});
