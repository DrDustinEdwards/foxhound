import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FORM_ACCOUNT_FIELD } from "~/lib/auth/roles";
import { hashEvidence } from "~/lib/disputes/approval";
import { createInMemoryDb, inMemoryMoneyWriter } from "./helpers/inmemory-db";
import { A, B, NOW, contextFor, evidenceBucket, seedAccount } from "./helpers/two-accounts";

// Every form a merchant can post leaves the other merchant's rows exactly as they were. Each case posts as
// Alpha: naming Beta's row, as a hand-crafted POST could, or naming none. Every form is also posted with
// Alpha's OWN ids, so a refusal comes from the account scope and not from a broken form.
// tenant-surface-coverage.test.ts fails on any action module this file does not import.

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const routes = {
  auditDashboard: await import("~/routes/app/audit/dashboard"),
  billing: await import("~/routes/app/billing/index"),
  disputeDetail: await import("~/routes/app/disputes/detail"),
  disputesIndex: await import("~/routes/app/disputes/index"),
  intelligence: await import("~/routes/app/intelligence/index"),
  paymentDetail: await import("~/routes/app/recovery/payments/detail"),
  payments: await import("~/routes/app/recovery/payments/index"),
  settingsAccount: await import("~/routes/app/settings/account"),
  settingsApiKeys: await import("~/routes/app/settings/api-keys"),
  settingsAudit: await import("~/routes/app/settings/audit"),
  settingsBrandVoice: await import("~/routes/app/settings/brand-voice"),
  settingsDisputes: await import("~/routes/app/settings/disputes"),
  settingsEmail: await import("~/routes/app/settings/email"),
  settingsIntegrations: await import("~/routes/app/settings/integrations"),
  settingsNotifications: await import("~/routes/app/settings/notifications"),
  settingsStripe: await import("~/routes/app/settings/stripe"),
  setup: await import("~/routes/app/setup"),
  settingsTeam: await import("~/routes/app/settings/team"),
};

type Fields = Record<string, string | string[] | File>;

/** What a post must answer: a status and a sentence in its body, or the error it throws. */
type Answer = { status: number; says: RegExp } | { threw: RegExp };

interface Case {
  name: string;
  action: unknown;
  /** The posted fields, for row-id prefix `px`: "beta" names Beta's rows, "alph" Alpha's own. */
  form: (px: string) => Fields;
  params?: (px: string) => Record<string, string>;
  /** For a form that names a row: what it answers when the row is Beta's. */
  refused?: Answer;
  /**
   * With Alpha's own ids: "writes" when Alpha's rows change, so the refusal above comes from the
   * account scope and not from a broken form; otherwise the answer the form stops at (an outside
   * service that is offline in tests, or a rule such as "the owner cannot be removed").
   */
  own: "writes" | Answer;
}

const pdf = () => new File(["%PDF-1.4 evidence"], "receipt.pdf", { type: "application/pdf" });

const ALPHA_EVIDENCE = await hashEvidence([
  { fieldName: "product_description", fieldValue: "Evidence alph 1" },
  { fieldName: "file_upload", fieldValue: `evidence/${A}/dsp_alph_1/receipt-alph-1.pdf` },
]);

const NOT_FOUND: Answer = { status: 404, says: /^Not Found$/ };
const NO_STRIPE_FOR_DISPUTE: Answer = {
  status: 409,
  says: /No connected Stripe account for this dispute\./,
};
const bulkNotFound = (px: string): Answer => ({
  status: 200,
  says: new RegExp(
    `"id":"fp_${px}_2","ok":false,"reason":"not_found".*"id":"fp_${px}_3","ok":false,"reason":"not_found"`,
  ),
});

const CASES: Case[] = [
  ...(
    [
      ["note", "writes"],
      ["cancel", "writes"],
      ["mark_recovered", "writes"],
      ["trigger", { status: 400, says: /No pending steps/ }],
      ["resend", { status: 400, says: /No email to resend/ }],
    ] as const
  ).map(([intent, own]) => ({
    name: `payment detail ${intent}`,
    action: routes.paymentDetail.action,
    form: () => ({ intent, note: "posted note" }),
    params: (px: string) => ({ id: `fp_${px}_2` }),
    refused: NOT_FOUND,
    own,
  })),
  ...(
    [
      [
        "trigger",
        {
          status: 200,
          says: /"id":"fp_alph_2","ok":false,"reason":"no_pending_step"/,
        },
      ],
      ["mark_recovered", "writes"],
      ["cancel", "writes"],
    ] as const
  ).map(([intent, own]) => ({
    name: `payments bulk ${intent}`,
    action: routes.payments.action,
    form: (px: string) => ({ intent, ids: [`fp_${px}_2`, `fp_${px}_3`] }),
    refused: bulkNotFound("beta"),
    own,
  })),
  ...(
    [
      ["save", "writes"],
      ["draft", NO_STRIPE_FOR_DISPUTE],
      ["approve", NO_STRIPE_FOR_DISPUTE],
      ["accept", NO_STRIPE_FOR_DISPUTE],
    ] as const
  ).map(([intent, own]) => ({
    name: `dispute ${intent}`,
    action: routes.disputeDetail.action,
    form: () => ({
      intent,
      narrative: "posted narrative",
      customer_ip: "203.0.113.9",
      confirm: "1",
      evidenceHash: ALPHA_EVIDENCE,
    }),
    params: (px: string) => ({ id: `dsp_${px}_1` }),
    refused: NOT_FOUND,
    own,
  })),
  {
    name: "dispute upload_file",
    action: routes.disputeDetail.action,
    form: () => ({ intent: "upload_file", kind: "receipt", file: pdf() }),
    params: (px) => ({ id: `dsp_${px}_1` }),
    refused: NOT_FOUND,
    own: "writes",
  },
  {
    name: "dispute delete_file",
    action: routes.disputeDetail.action,
    form: (px) => ({ intent: "delete_file", evidence_id: `evf_${px}_1` }),
    params: (px) => ({ id: `dsp_${px}_1` }),
    refused: NOT_FOUND,
    own: "writes",
  },
  {
    // Alpha's own dispute in the path, Beta's file in the form.
    name: "dispute delete_file, mixed ids",
    action: routes.disputeDetail.action,
    form: (px) => ({ intent: "delete_file", evidence_id: `evf_${px}_1` }),
    params: () => ({ id: "dsp_alph_1" }),
    refused: { status: 404, says: /That file was not found\./ },
    own: "writes",
  },
  {
    name: "dispute sync_dispute",
    action: routes.disputeDetail.action,
    form: (px) => ({ intent: "sync_dispute", stripe_dispute_id: `dp_${px}_1` }),
    params: (px) => ({ id: `dsp_${px}_1` }),
    refused: NOT_FOUND,
    own: { status: 500, says: /Could not import the dispute/ },
  },
  {
    name: "fraud warning dismiss_warning",
    action: routes.disputesIndex.action,
    form: (px) => ({ intent: "dismiss_warning", warning_id: `efw_${px}_1` }),
    refused: { status: 409, says: /That warning is no longer open\./ },
    own: "writes",
  },
  {
    name: "fraud warning refund_warning",
    action: routes.disputesIndex.action,
    form: (px) => ({ intent: "refund_warning", warning_id: `efw_${px}_1` }),
    refused: { status: 404, says: /That warning was not found\./ },
    // It reaches the refund, which needs the Stripe key.
    own: { threw: /ENCRYPTION_KEY is not set/ },
  },
  {
    name: "fraud warning refund_warning_confirm",
    action: routes.disputesIndex.action,
    form: (px) => ({
      intent: "refund_warning_confirm",
      warning_id: `efw_${px}_1`,
    }),
    refused: { status: 404, says: /That warning was not found\./ },
    own: { status: 200, says: /"efwConfirm":"efw_alph_1"/ },
  },
  {
    // A Stripe id, not a row: Foxhound asks Alpha's own Stripe account for it, which is offline here.
    name: "dispute import from Stripe",
    action: routes.disputesIndex.action,
    form: (px) => ({ intent: "sync", stripe_dispute_id: `dp_${px}_2` }),
    own: { status: 500, says: /Could not import the dispute/ },
  },
  {
    name: "api key revoke",
    action: routes.settingsApiKeys.action,
    form: (px) => ({ _action: "revoke", keyId: `key_${px}_1` }),
    refused: { status: 403, says: /That key is not on this account\./ },
    own: "writes",
  },
  ...["remove", "enable"].map((intent) => ({
    name: `integration ${intent}`,
    action: routes.settingsIntegrations.action,
    form: (px: string) => ({ _action: intent, id: `int_${px}_1` }),
    refused: { status: 403, says: /That connection is not on this account\./ },
    own: "writes" as const,
  })),
  {
    name: "integration resend",
    action: routes.settingsIntegrations.action,
    form: (px) => ({ _action: "resend", id: `dlv_${px}_2` }),
    refused: { status: 409, says: /That connection is off\./ },
    own: "writes",
  },
  {
    name: "integration key revoke",
    action: routes.settingsIntegrations.action,
    form: (px) => ({ _action: "revoke_key", id: `ikey_${px}_1` }),
    refused: { status: 403, says: /That key is not on this account\./ },
    own: "writes",
  },
  {
    // The second, non-owner member: the owner can never be removed.
    name: "team remove member",
    action: routes.settingsTeam.action,
    form: (px) => ({
      _action: "remove",
      memberId: `m_${px}_2`,
      confirm: "remove",
    }),
    refused: { status: 403, says: /That member is not on this account\./ },
    own: "writes",
  },
  {
    name: "brand voice",
    action: routes.settingsBrandVoice.action,
    form: (px) => ({ connectionId: `conn_${px}`, voice_soft: "posted voice" }),
    refused: {
      status: 400,
      says: /Connect Stripe before setting a brand voice\./,
    },
    own: "writes",
  },
  {
    name: "email sender",
    action: routes.settingsEmail.action,
    form: (px) => ({
      _action: "sender",
      connectionId: `conn_${px}`,
      senderName: "Posted Sender",
    }),
    refused: {
      status: 400,
      says: /Connect Stripe before setting a sender name\./,
    },
    own: "writes",
  },
  {
    name: "stripe disconnect",
    action: routes.settingsStripe.action,
    form: (px) => ({
      _action: "disconnect-stripe",
      connectionId: `conn_${px}`,
    }),
    refused: { status: 403, says: /That connection is not on this account\./ },
    own: "writes",
  },
  ...["toggle", "delete"].map((intent) => ({
    name: `alert ${intent}`,
    action: routes.settingsNotifications.action,
    form: (px: string) => ({
      _action: intent,
      alertId: `al_${px}_1`,
      enabled: "false",
    }),
    refused: { status: 400, says: /Select an alert\./ },
    own: "writes" as const,
  })),

  // Forms that name no row (or ignore the one posted): they act on the active account, and Beta
  // is the bystander.
  ...["features", "test-email"].map((intent) => ({
    name: `email ${intent}`,
    action: routes.settingsEmail.action,
    form: (px: string) => ({
      _action: intent,
      connectionId: `conn_${px}`,
      replyToEmail: "reply@example.com",
      liveSendsEnabled: "on",
    }),
    own: "writes" as const,
  })),
  {
    name: "start recovering",
    action: routes.setup.action,
    form: () => ({
      intent: "start",
      senderName: "Posted",
      replyToEmail: "reply@example.com",
      notificationEmail: "posted@example.com",
    }),
    own: "writes",
  },
  {
    name: "alert create",
    action: routes.settingsNotifications.action,
    form: () => ({
      _action: "create",
      metric: "recovery_rate_pct",
      direction: "below",
      threshold: "5",
      label: "Posted alert",
      channel: "email",
    }),
    own: "writes",
  },
  {
    name: "notification delivery",
    action: routes.settingsNotifications.action,
    form: () => ({ notificationEmail: "posted@example.com" }),
    own: "writes",
  },
  {
    name: "api key create",
    action: routes.settingsApiKeys.action,
    form: () => ({ _action: "create", label: "Posted" }),
    own: "writes",
  },
  {
    name: "team invite",
    action: routes.settingsTeam.action,
    form: () => ({ _action: "invite", email: "invitee@example.com" }),
    own: "writes",
  },
  {
    name: "account profile",
    action: routes.settingsAccount.action,
    form: () => ({ intent: "profile", name: "Posted Name" }),
    own: "writes",
  },
  {
    name: "account cancel",
    action: routes.settingsAccount.action,
    form: () => ({ intent: "cancel-account", confirm: "cancel" }),
    own: "writes",
  },
  {
    name: "audit settings",
    action: routes.settingsAudit.action,
    form: () => ({ audit_lookback_days: "60", audit_auto_run: "on" }),
    own: "writes",
  },
  {
    name: "audit dashboard settings",
    action: routes.auditDashboard.action,
    form: () => ({ audit_lookback_days: "60", audit_auto_run: "on" }),
    own: "writes",
  },
  {
    name: "dispute settings toggle",
    action: routes.settingsDisputes.action,
    form: () => ({ _action: "toggle_disputes", enabled: "false" }),
    own: "writes",
  },
  {
    name: "dispute settings save",
    action: routes.settingsDisputes.action,
    form: () => ({
      dispute_product_description: "Posted products",
      dispute_auto_submit: "on",
    }),
    own: "writes",
  },
  {
    name: "billing setup",
    action: routes.billing.action,
    form: () => ({ intent: "setup_billing" }),
    // Stripe is offline in tests.
    own: { status: 400, says: /Could not start billing setup\./ },
  },
  {
    name: "intelligence report",
    action: routes.intelligence.action,
    form: () => ({ intent: "generate", month: "2026-08" }),
    own: "writes",
  },
];

let sqlite: Database.Database;
const outbound: string[] = [];

function fresh(): void {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  seedAccount(sqlite, A, "Alpha Ltd", 1, 2);
  seedAccount(sqlite, B, "Beta Ltd", 7, 3);
  // A second, non-owner member on each account, whom team remove can act on.
  for (const [accountId, px] of [
    [A, "alph"],
    [B, "beta"],
  ]) {
    sqlite
      .prepare(
        "INSERT INTO account_members (id, account_id, user_id, role, status, created_at) VALUES (?, ?, ?, 'member', 'active', 1000)",
      )
      .run(`m_${px}_2`, accountId, `user_${px}_2`);
  }
}

const MERCHANT_TABLES = (): string[] =>
  (
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
      name: string;
    }[]
  )
    .map((t) => t.name)
    .filter((name) =>
      (
        sqlite.prepare(`PRAGMA table_info("${name}")`).all() as {
          name: string;
        }[]
      ).some((c) => c.name === "account_id"),
    );

/** Every row one merchant owns, in every merchant table, plus its accounts row. */
function snapshotOf(accountId: string): string {
  const rows: Record<string, unknown[]> = {
    accounts: sqlite.prepare("SELECT * FROM accounts WHERE id = ?").all(accountId),
  };
  for (const table of MERCHANT_TABLES()) {
    rows[table] = sqlite
      .prepare(`SELECT * FROM "${table}" WHERE account_id = ? ORDER BY rowid`)
      .all(accountId);
  }
  return JSON.stringify(rows);
}

/** What a post answered: an HTTP status and body, or the error it threw. */
type Outcome = { status: number; body: string } | { threw: string };

async function post(c: Case, px: string, drawnFor?: string): Promise<Outcome> {
  const form = new FormData();
  if (drawnFor) form.append(FORM_ACCOUNT_FIELD, drawnFor);
  for (const [key, value] of Object.entries(c.form(px))) {
    for (const one of Array.isArray(value) ? value : [value]) form.append(key, one);
  }
  // A fresh writer per post: its seen-keys set would otherwise swallow an earlier case's key.
  const ctx = contextFor(sqlite, A, "Alpha Ltd", {
    MONEY_WRITER: inMemoryMoneyWriter(() => sqlite).binding,
    EVIDENCE: evidenceBucket(() => sqlite),
    BETTER_AUTH_URL: "https://foxhoundapp.test",
  });
  try {
    return await answered(
      await (c.action as (a: unknown) => Promise<unknown>)({
        context: ctx,
        request: new Request("https://foxhoundapp.test/app", {
          method: "POST",
          body: form,
        }),
        params: c.params?.(px) ?? {},
      }),
    );
  } catch (thrown) {
    if (thrown instanceof Response) return answered(thrown);
    if ((thrown as { type?: string }).type === "DataWithResponseInit") return answered(thrown);
    return { threw: thrown instanceof Error ? thrown.message : String(thrown) };
  }
}

/** A Response, React Router's data(), or a plain object, read as a status and a body. */
async function answered(result: unknown): Promise<Outcome> {
  if (result instanceof Response) return { status: result.status, body: await result.text() };
  const wrapped = result as {
    type?: string;
    data?: unknown;
    init?: { status?: number };
  } | null;
  if (wrapped?.type === "DataWithResponseInit") {
    return {
      status: wrapped.init?.status ?? 200,
      body: JSON.stringify(wrapped.data),
    };
  }
  return { status: 200, body: JSON.stringify(result ?? null) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  outbound.length = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    outbound.push(`${request.method} ${request.url} ${await request.text()}`);
    return Response.json({ error: { message: "offline in tests" } }, { status: 503 });
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function expectAnswer(outcome: Outcome, expected: Answer, what: string): void {
  if ("threw" in expected) {
    expect("threw" in outcome ? outcome.threw : outcome, what).toMatch(expected.threw);
    return;
  }
  expect(outcome, what).toMatchObject({ status: expected.status });
  expect("body" in outcome ? outcome.body : outcome.threw, what).toMatch(expected.says);
}

describe("no form changes another merchant's rows", () => {
  for (const c of CASES) {
    it(`${c.name} leaves Beta untouched`, async () => {
      fresh();
      const before = snapshotOf(B);
      const outcome = await post(c, "beta");
      expect(snapshotOf(B), `${c.name} wrote Beta's rows`).toBe(before);
      expect(outbound.filter((call) => /_beta|acct_stripe_beta/.test(call))).toEqual([]);
      if (c.refused) expectAnswer(outcome, c.refused, `${c.name} with Beta's ids`);
    });
  }
});

describe("a tab left open on the other account changes nothing", () => {
  // These two do not read the form through accountPost: one names its dispute in the path, the other only writes a report.
  const outside: unknown[] = [routes.disputeDetail.action, routes.intelligence.action];
  for (const c of CASES.filter((one) => !outside.includes(one.action))) {
    it(`${c.name} drawn for Beta is refused, and drawn for Alpha is not`, async () => {
      fresh();
      const before = snapshotOf(A);
      expectAnswer(
        await post(c, "alph", B),
        { status: 409, says: /Reload the page and try again\./ },
        c.name,
      );
      expect(snapshotOf(A)).toBe(before);
      expect(outbound).toEqual([]);
      expect(await post(c, "alph", A)).not.toMatchObject({ status: 409 });
    });
  }
});

describe("the same forms act on the merchant's own rows", () => {
  for (const c of CASES) {
    it(`${c.name} with Alpha's own ids`, async () => {
      fresh();
      const before = snapshotOf(A);
      const outcome = await post(c, "alph");
      if (c.own === "writes") {
        expect(outcome, `${c.name} threw`).not.toHaveProperty("threw");
        expect(snapshotOf(A), `${c.name} did nothing with Alpha's own ids`).not.toBe(before);
      } else {
        expectAnswer(outcome, c.own, `${c.name} with Alpha's own ids`);
      }
    });
  }
});
