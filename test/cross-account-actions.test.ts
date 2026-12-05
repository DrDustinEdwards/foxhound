import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createInMemoryDb, inMemoryMoneyWriter } from "./helpers/inmemory-db";
import { A, B, NOW, contextFor, seedAccount } from "./helpers/two-accounts";

// Every form a merchant can post leaves the other merchant's rows exactly as they were.
//
// Each case posts as Alpha. Where the form names a row, it names Beta's row, as a hand-crafted
// POST could; where it names none, the action acts on the active account and Beta is the
// bystander. Either way every Beta row in every merchant table must read back byte-identical, and
// nothing may leave for Stripe or a mailbox carrying a Beta identifier. Cases marked `control`
// also post Alpha's OWN ids and must change Alpha's rows, so the refusal is the check and not a
// broken form. tenant-surface-coverage.test.ts fails on any action module this file does not import.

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
  settingsNotifications: await import("~/routes/app/settings/notifications"),
  settingsStripe: await import("~/routes/app/settings/stripe"),
  settingsTeam: await import("~/routes/app/settings/team"),
};

type Fields = Record<string, string | string[] | File>;

interface Case {
  name: string;
  action: unknown;
  /** The posted fields, for row-id prefix `px`: "beta" names Beta's rows, "alph" Alpha's own. */
  form: (px: string) => Fields;
  params?: (px: string) => Record<string, string>;
  /** Posting Alpha's own ids changes Alpha's rows (pure database writes only). */
  control?: true;
}

const pdf = () => new File(["%PDF-1.4 evidence"], "receipt.pdf", { type: "application/pdf" });

const CASES: Case[] = [
  // Forms that name a row: the row is Beta's.
  ...["note", "cancel", "mark_recovered", "trigger", "resend"].map((intent) => ({
    name: `payment detail ${intent}`,
    action: routes.paymentDetail.action,
    form: () => ({ intent, note: "posted note" }),
    params: (px: string) => ({ id: `fp_${px}_2` }),
    control: intent === "note" || intent === "cancel" ? (true as const) : undefined,
  })),
  ...["trigger", "mark_recovered", "cancel"].map((intent) => ({
    name: `payments bulk ${intent}`,
    action: routes.payments.action,
    form: (px: string) => ({ intent, ids: [`fp_${px}_2`, `fp_${px}_3`] }),
    control: intent === "cancel" ? (true as const) : undefined,
  })),
  ...["save", "draft", "approve", "accept"].map((intent) => ({
    name: `dispute ${intent}`,
    action: routes.disputeDetail.action,
    form: () => ({
      intent,
      narrative: "posted narrative",
      customer_ip: "203.0.113.9",
      confirm: "1",
    }),
    params: (px: string) => ({ id: `dsp_${px}_1` }),
    control: intent === "save" ? (true as const) : undefined,
  })),
  {
    name: "dispute upload_file",
    action: routes.disputeDetail.action,
    form: () => ({ intent: "upload_file", file: pdf() }),
    params: (px) => ({ id: `dsp_${px}_1` }),
  },
  {
    name: "dispute delete_file",
    action: routes.disputeDetail.action,
    form: (px) => ({ intent: "delete_file", evidence_id: `evf_${px}_1` }),
    params: (px) => ({ id: `dsp_${px}_1` }),
    control: true,
  },
  {
    // Alpha's own dispute in the path, Beta's file in the form.
    name: "dispute delete_file, mixed ids",
    action: routes.disputeDetail.action,
    form: (px) => ({ intent: "delete_file", evidence_id: `evf_${px}_1` }),
    params: () => ({ id: "dsp_alph_1" }),
  },
  {
    name: "dispute sync_dispute",
    action: routes.disputeDetail.action,
    form: (px) => ({ intent: "sync_dispute", stripe_dispute_id: `dp_${px}_1` }),
    params: (px) => ({ id: `dsp_${px}_1` }),
  },
  ...["dismiss_warning", "refund_warning", "refund_warning_confirm"].map((intent) => ({
    name: `fraud warning ${intent}`,
    action: routes.disputesIndex.action,
    form: (px: string) => ({ intent, warning_id: `efw_${px}_1` }),
    control: intent === "dismiss_warning" ? (true as const) : undefined,
  })),
  {
    name: "dispute import from Stripe",
    action: routes.disputesIndex.action,
    form: (px) => ({ intent: "sync", stripe_dispute_id: `dp_${px}_2` }),
  },
  {
    name: "api key revoke",
    action: routes.settingsApiKeys.action,
    form: (px) => ({ _action: "revoke", keyId: `key_${px}_1` }),
    control: true,
  },
  {
    name: "team remove member",
    action: routes.settingsTeam.action,
    form: (px) => ({ _action: "remove", memberId: `m_${px}`, confirm: "remove" }),
  },
  {
    name: "brand voice",
    action: routes.settingsBrandVoice.action,
    form: (px) => ({ connectionId: `conn_${px}`, voice_soft: "posted voice" }),
  },
  ...["sender", "features", "test-email"].map((intent) => ({
    name: `email ${intent}`,
    action: routes.settingsEmail.action,
    form: (px: string) => ({
      _action: intent,
      connectionId: `conn_${px}`,
      senderName: "Posted Sender",
      replyToEmail: "reply@example.com",
      liveSendsEnabled: "on",
    }),
    control: intent === "sender" ? (true as const) : undefined,
  })),
  {
    name: "stripe disconnect",
    action: routes.settingsStripe.action,
    form: (px) => ({ _action: "disconnect-stripe", connectionId: `conn_${px}` }),
  },
  ...["toggle", "delete"].map((intent) => ({
    name: `alert ${intent}`,
    action: routes.settingsNotifications.action,
    form: (px: string) => ({ _action: intent, alertId: `al_${px}_1`, enabled: "false" }),
    control: true as const,
  })),

  // Forms that name no row: they act on the active account, and Beta is the bystander.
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
    control: true,
  },
  {
    name: "notification delivery",
    action: routes.settingsNotifications.action,
    form: () => ({ notificationEmail: "posted@example.com" }),
  },
  {
    name: "api key create",
    action: routes.settingsApiKeys.action,
    form: () => ({ _action: "create", label: "Posted" }),
  },
  {
    name: "team invite",
    action: routes.settingsTeam.action,
    form: () => ({ _action: "invite", email: "invitee@example.com" }),
  },
  {
    name: "account profile",
    action: routes.settingsAccount.action,
    form: () => ({ intent: "profile", name: "Posted Name" }),
  },
  {
    name: "account cancel",
    action: routes.settingsAccount.action,
    form: () => ({ intent: "cancel-account", confirm: "cancel" }),
  },
  {
    name: "audit settings",
    action: routes.settingsAudit.action,
    form: () => ({ audit_lookback_days: "60", audit_auto_run: "on" }),
  },
  {
    name: "audit dashboard settings",
    action: routes.auditDashboard.action,
    form: () => ({ audit_lookback_days: "60", audit_auto_run: "on" }),
  },
  {
    name: "dispute settings toggle",
    action: routes.settingsDisputes.action,
    form: () => ({ _action: "toggle_disputes", enabled: "false" }),
  },
  {
    name: "dispute settings save",
    action: routes.settingsDisputes.action,
    form: () => ({ dispute_product_description: "Posted products", dispute_auto_submit: "on" }),
  },
  {
    name: "billing setup",
    action: routes.billing.action,
    form: () => ({ intent: "setup_billing" }),
  },
  {
    name: "intelligence report",
    action: routes.intelligence.action,
    form: () => ({ intent: "generate", month: "2026-07" }),
  },
];

let sqlite: Database.Database;
const outbound: string[] = [];

// Evidence files live in R2; the stand-in keeps whatever is put and answers it back.
function evidenceBucket() {
  const objects = new Map<string, unknown>();
  return {
    put: async (key: string, value: unknown) => void objects.set(key, value),
    get: async (key: string) =>
      objects.has(key) || key.startsWith("evidence/")
        ? {
            body: new Response(`file ${key}`).body,
            httpMetadata: { contentType: "application/pdf" },
          }
        : null,
    delete: async (key: string) => void objects.delete(key),
    head: async () => null,
  };
}

function fresh(): void {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  seedAccount(sqlite, A, "Alpha Ltd", 1, 2);
  seedAccount(sqlite, B, "Beta Ltd", 7, 3);
}

const MERCHANT_TABLES = (): string[] =>
  (
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
      name: string;
    }[]
  )
    .map((t) => t.name)
    .filter((name) =>
      (sqlite.prepare(`PRAGMA table_info("${name}")`).all() as { name: string }[]).some(
        (c) => c.name === "account_id",
      ),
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

async function post(c: Case, px: string): Promise<void> {
  const form = new FormData();
  for (const [key, value] of Object.entries(c.form(px))) {
    for (const one of Array.isArray(value) ? value : [value]) form.append(key, one);
  }
  // A fresh writer per post: its seen-keys set would otherwise swallow an earlier case's key.
  const ctx = contextFor(sqlite, A, "Alpha Ltd", {
    MONEY_WRITER: inMemoryMoneyWriter(() => sqlite).binding,
    EVIDENCE: evidenceBucket(),
  });
  try {
    await (c.action as (a: unknown) => Promise<unknown>)({
      context: ctx,
      request: new Request("https://foxhoundapp.test/app", { method: "POST", body: form }),
      params: c.params?.(px) ?? {},
    });
  } catch {
    // A refusal thrown as a Response, or a missing outside service: what matters is what was written.
  }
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

describe("no form changes another merchant's rows", () => {
  for (const c of CASES) {
    it(`${c.name} leaves Beta untouched`, async () => {
      fresh();
      const before = snapshotOf(B);
      await post(c, "beta");
      expect(snapshotOf(B), `${c.name} wrote Beta's rows`).toBe(before);
      expect(outbound.filter((call) => /_beta|acct_stripe_beta/.test(call))).toEqual([]);
    });
  }
});

describe("the same forms do act on the merchant's own rows", () => {
  for (const c of CASES.filter((one) => one.control)) {
    it(`${c.name} changes Alpha's own rows`, async () => {
      fresh();
      const before = snapshotOf(A);
      await post(c, "alph");
      expect(snapshotOf(A), `${c.name} did nothing with Alpha's own ids`).not.toBe(before);
    });
  }
});
