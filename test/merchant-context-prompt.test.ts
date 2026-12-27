import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection, addFailedPayment } from "./helpers/seed";

// The merchant-context fields set in settings must reach the model: every case
// changes a column and observes the prompt, through
//   accounts row -> queryDueRecoverySteps -> toEmailContext -> buildUserPrompt.

const harness = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { queryDueRecoverySteps, toEmailContext } = await import("~/lib/cron/due-steps");
const { buildUserPrompt } = await import("~/lib/recovery/email-generation");
const { buildGenerateEmailInput } = await import("~/lib/engine/execute-step");

const ACCOUNT = "acct_1";
const NOW = new Date(10_000_000);

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];

beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
});

function seedAccount(context: {
  merchantIndustry?: string;
  primaryCustomerType?: string;
  merchantMrrSelfReported?: number;
  currency?: string;
}): void {
  addAccount(sqlite, { id: ACCOUNT, liveSendsEnabled: true, ...context });
  addConnection(sqlite, { id: "c1", senderName: "Alex from Acme" });
  addFailedPayment(sqlite, { id: "fp1", amountCents: 9900, stripeConnectionId: "c1" });
  sqlite
    .prepare(
      "INSERT INTO recovery_steps (id, account_id, failed_payment_id, step_type, step_number, scheduled_at, attempt_count) VALUES ('s1', ?, 'fp1', 'email', 1, 1000, 0)",
    )
    .run(ACCOUNT);
}

/** The whole path, from the stored row to the text the model receives. */
async function promptForAccount(): Promise<string> {
  const rows = await queryDueRecoverySteps({} as Env, NOW);
  expect(rows).toHaveLength(1);
  const ctx = toEmailContext(rows[0]);
  // buildGenerateEmailInput is the production assembly, not a hand-built object.
  return buildUserPrompt(buildGenerateEmailInput("https://foxhoundapp.test/u/1", ctx));
}

describe("merchant context in the recovery prompt", () => {
  it("all three fields reach the prompt, in order and joined by a space", async () => {
    seedAccount({
      merchantIndustry: "SaaS",
      primaryCustomerType: "B2B",
      merchantMrrSelfReported: 500_000,
    });
    expect(await promptForAccount()).toContain(
      "Merchant context: SaaS business serving B2B customers with ~$5,000/month MRR",
    );
  });

  it("the MRR is in the account's currency, never dollars", async () => {
    seedAccount({ merchantMrrSelfReported: 500_000, currency: "jpy" });
    expect(await promptForAccount()).toContain("Merchant context: with ~¥500,000/month MRR");
  });

  it("a merchant who filled nothing gets no context line and no placeholder", async () => {
    seedAccount({});
    const prompt = await promptForAccount();
    expect(prompt).not.toContain("Merchant context");
    expect(prompt).not.toContain("null");
    expect(prompt).not.toContain("undefined");
  });
});
