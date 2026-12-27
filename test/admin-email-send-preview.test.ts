import { beforeEach, describe, expect, it, vi } from "vitest";

import { adminAuditLog, apiKeys } from "~/db/schema";
import { MCP_TOKEN_PREFIX, MCP_TOKEN_SCOPE } from "~/lib/auth/mcp-tokens";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addAccount, addConnection, addFailedPayment } from "./helpers/seed";

// Owner-only send or preview of any email on the admin API: two credentials, test recipients only,
// previews send nothing, sends are audited, and no tracking or real customer data appears.

const sendSpies = vi.hoisted(() => ({
  sendJobEmail: null as unknown as ReturnType<typeof vi.fn>,
  sendTransactionalEmail: null as unknown as ReturnType<typeof vi.fn>,
  sendRenderedTransactionalEmail: null as unknown as ReturnType<typeof vi.fn>,
}));
vi.mock("~/lib/email/send", async (importOriginal) => {
  const real = await importOriginal<typeof import("~/lib/email/send")>();
  sendSpies.sendJobEmail = vi.fn(real.sendJobEmail);
  sendSpies.sendTransactionalEmail = vi.fn(real.sendTransactionalEmail);
  sendSpies.sendRenderedTransactionalEmail = vi.fn(real.sendRenderedTransactionalEmail);
  return {
    ...real,
    sendJobEmail: sendSpies.sendJobEmail,
    sendTransactionalEmail: sendSpies.sendTransactionalEmail,
    sendRenderedTransactionalEmail: sendSpies.sendRenderedTransactionalEmail,
  };
});

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { handleAdminApiRequest } = await import("~/lib/admin-api/handler.server");
const { sha256Hex } = await import("@dustinedwards/site-runtime/encoding");

const ORIGIN = "https://foxhoundapp.test";
const ADMIN = "dustin@foxhound.test";
const SECOND_ADMIN = "second@foxhound.test";
const TEST_INBOX = "inbox@mailtest.test";
const STRANGER = "stranger@elsewhere.test";
const MERCHANT = "acct_alpha";
const SENDER_NAME = "Acme Billing";
const REPLY_TO = "help@acme.test";
const BRAND_VOICE = "Warm, brief, never pushy";
const REAL_CUSTOMER_EMAIL = "realperson@shopper.test";
const REAL_CUSTOMER_NAME = "Quentin Realname";
const NOW = new Date("2026-10-15T12:00:00.000Z");

const ALL_TYPES = [
  "recovery_day1",
  "recovery_day3",
  "recovery_day7",
  "recovery_day14",
  "recovery_day30",
  "recovery_revoked",
  "winback_step1",
  "winback_step2",
  "winback_step3",
  "expiring_card",
  "expiring_card_no_payment_method",
  "recovery_resend",
  "settings_test",
  "setup_connected",
  "setup_reminder",
  "weekly_digest",
  "recovery_notification",
  "sequence_complete",
  "alert_threshold",
  "alert_critical_customers",
  "dispute_created",
  "dispute_reminder",
  "dispute_auto_submitted",
  "dispute_auto_submit_failed",
  "dispute_won",
  "dispute_lost",
  "monthly_audit",
  "team_invite",
  "sign_in_link",
  "cron_failure",
  "cron_stale",
  "email_failed_alert",
];

interface SentMessage {
  from: { email: string; name: string };
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  headers?: Record<string, string>;
}

let sent: SentMessage[] = [];

function env(overrides: Record<string, unknown> = {}): Env {
  return {
    DB: {
      prepare: () => ({
        run: async () => ({ meta: { size_after: 4096 } }),
        all: async () => ({ results: [] }),
      }),
    },
    ADMIN_EMAIL: ADMIN,
    CO_OWNER_EMAILS: SECOND_ADMIN,
    ADMIN_EMAIL_TEST_RECIPIENTS: TEST_INBOX,
    BETTER_AUTH_URL: ORIGIN,
    ENCRYPTION_KEY: "ab".repeat(32),
    EMAIL: {
      send: async (message: SentMessage) => {
        sent.push(message);
        return { id: `msg_${sent.length}` };
      },
    },
    RATE_LIMITER: {
      idFromName: (n: string) => n,
      get: () => ({ hit: async () => ({ ok: true, retryAfterSeconds: 60 }) }),
    },
    ...overrides,
  } as unknown as Env;
}

async function seed() {
  const { db, sqlite } = createInMemoryDb();
  harness.db = db;
  addAccount(sqlite, { id: MERCHANT, notificationEmail: "owner@acme.test" });
  addConnection(sqlite, {
    accountId: MERCHANT,
    senderName: SENDER_NAME,
    replyToEmail: REPLY_TO,
    brandVoice: BRAND_VOICE,
  });
  // No preview or send may carry this real customer's address or name.
  addFailedPayment(sqlite, {
    accountId: MERCHANT,
    customerEmail: REAL_CUSTOMER_EMAIL,
    customerName: REAL_CUSTOMER_NAME,
  });
  const admin = `${MCP_TOKEN_PREFIX}admin`;
  const merchantKey = `${MCP_TOKEN_PREFIX}merchant`;
  for (const [token, scope, accountId] of [
    [admin, MCP_TOKEN_SCOPE.ADMIN, null],
    [merchantKey, MCP_TOKEN_SCOPE.MERCHANT, MERCHANT],
  ] as const) {
    await db.insert(apiKeys).values({
      id: `key_${token}`,
      accountId,
      keyHash: await sha256Hex(token),
      label: "test",
      scope,
      createdAt: NOW,
    });
  }
  return { db, sqlite, keys: { admin, merchant: merchantKey } };
}

async function api(
  path: string,
  opts: {
    key?: string | null;
    actor?: string | null;
    method?: string;
    body?: unknown;
    env?: Env;
  } = {},
) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.key) headers.Authorization = `Bearer ${opts.key}`;
  if (opts.actor) headers["Foxhound-Acting-Admin"] = opts.actor;
  const res = (await handleAdminApiRequest(
    new Request(`${ORIGIN}/api/admin/v1${path}`, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
    opts.env ?? env(),
  )) as Response;
  const text = await res.text();
  return {
    status: res.status,
    text,
    json: (text ? JSON.parse(text) : null) as Record<string, unknown>,
  };
}

const post = (
  key: string,
  path: string,
  body: unknown,
  extra: { actor?: string; env?: Env } = {},
) => api(path, { key, actor: extra.actor ?? ADMIN, method: "POST", body, env: extra.env });

/** Every table's row count, so a test can prove nothing else was written. */
function tableCounts(
  sqlite: ReturnType<typeof createInMemoryDb>["sqlite"],
): Record<string, number> {
  const tables = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%'",
    )
    .all() as { name: string }[];
  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      (sqlite.prepare(`SELECT count(*) AS n FROM "${name}"`).get() as { n: number }).n,
    ]),
  );
}

function withoutLogs(counts: Record<string, number>) {
  return Object.fromEntries(
    Object.entries(counts).filter(
      ([name]) => name !== "admin_audit_log" && name !== "admin_api_calls",
    ),
  );
}

beforeEach(() => {
  sent = [];
  sendSpies.sendJobEmail?.mockClear();
  sendSpies.sendTransactionalEmail?.mockClear();
  sendSpies.sendRenderedTransactionalEmail?.mockClear();
});

describe("the admin API's two credentials guard every email route", () => {
  it("no key, or a merchant key, is a 401 and nothing is sent", async () => {
    const { keys } = await seed();
    for (const key of [null, keys.merchant]) {
      for (const path of ["/emails", "/emails/preview", "/emails/send"]) {
        const { status } = await api(path, {
          key,
          actor: ADMIN,
          method: path === "/emails" ? "GET" : "POST",
          body: path === "/emails" ? undefined : { type: "recovery_day1" },
        });
        expect(status, `${String(key)} ${path}`).toBe(401);
      }
    }
    expect(sent).toEqual([]);
  });

  it("an acting person who is not on ADMIN_EMAIL is a 403 and nothing is sent", async () => {
    const { keys } = await seed();
    const { status } = await post(
      keys.admin,
      "/emails/send",
      { type: "recovery_day1" },
      { actor: STRANGER },
    );
    expect(status).toBe(403);
    expect(sent).toEqual([]);
  });
});

describe("mail goes only to the caller or the configured test inboxes", () => {
  it("the caller's own address in any case, and an allow-listed inbox, are accepted", async () => {
    const { keys } = await seed();
    for (const to of [ADMIN.toUpperCase(), TEST_INBOX]) {
      const { status, json } = await post(keys.admin, "/emails/send", {
        types: ["sign_in_link"],
        to,
      });
      expect(status, `${to}: ${JSON.stringify(json)}`).toBe(200);
    }
    expect(sent.map((m) => m.to)).toEqual([ADMIN, TEST_INBOX]);
  });

  it("any other address, another admin's included, is refused with no send", async () => {
    const { keys } = await seed();
    for (const to of [
      STRANGER,
      SECOND_ADMIN,
      REAL_CUSTOMER_EMAIL,
      `${ADMIN}\r\nBcc: ${STRANGER}`,
      `${ADMIN}, ${STRANGER}`,
      "",
    ]) {
      const { status, json } = await post(keys.admin, "/emails/send", {
        types: ["recovery_day1"],
        to,
      });
      expect(status, JSON.stringify(to)).toBe(400);
      expect(String(json.error), JSON.stringify(to)).toMatch(
        /ADMIN_EMAIL_TEST_RECIPIENTS|own address/,
      );
    }
    expect(sent).toEqual([]);
  });

  it("with the allow list unset, only the caller's own address is accepted", async () => {
    const { keys } = await seed();
    const bare = env({ ADMIN_EMAIL_TEST_RECIPIENTS: undefined });
    expect(
      (
        await post(
          keys.admin,
          "/emails/send",
          { types: ["sign_in_link"], to: TEST_INBOX },
          { env: bare },
        )
      ).status,
    ).toBe(400);
    expect(
      (await post(keys.admin, "/emails/send", { types: ["sign_in_link"] }, { env: bare })).status,
    ).toBe(200);
    expect(sent.map((m) => m.to)).toEqual([ADMIN]);
  });
});

describe("every type previews, and a preview sends nothing", () => {
  it("each type renders subject, HTML and text with no real customer in it, and nothing is sent or written", async () => {
    const { sqlite, keys } = await seed();
    const before = withoutLogs(tableCounts(sqlite));
    for (const type of ALL_TYPES) {
      const res = await post(keys.admin, "/emails/preview", { type, account_id: MERCHANT });
      expect(res.status, `${type}: ${res.text}`).toBe(200);
      expect(res.text, type).not.toContain(REAL_CUSTOMER_EMAIL);
      expect(res.text, type).not.toContain(REAL_CUSTOMER_NAME);
      const preview = (
        res.json.data as {
          preview: { subject: string; html: string; text: string; from: string; to: string };
        }
      ).preview;
      expect(preview.subject.length, type).toBeGreaterThan(3);
      expect(preview.html, type).toMatch(/<html|<body|<table/i);
      expect(preview.text.length, type).toBeGreaterThan(20);
      expect(preview.to, type).toBe(ADMIN);
    }
    expect(sent).toEqual([]);
    expect(sendSpies.sendJobEmail).not.toHaveBeenCalled();
    expect(sendSpies.sendTransactionalEmail).not.toHaveBeenCalled();
    expect(sendSpies.sendRenderedTransactionalEmail).not.toHaveBeenCalled();
    expect(withoutLogs(tableCounts(sqlite))).toEqual(before);
  });
});

describe("a send goes through the send module, with Reply-To, and is audited", () => {
  // Only the two admin logs may grow: no email_sends, engagement, step, outcome or billing row.
  it("sends every type, with no tracking link, no real customer and no record but the admin logs", async () => {
    const { sqlite, keys } = await seed();
    const before = withoutLogs(tableCounts(sqlite));
    const { status, json } = await post(keys.admin, "/emails/send", {
      types: "all",
      account_id: MERCHANT,
    });
    expect(status, JSON.stringify(json)).toBe(200);
    const results = (json.data as { results: { type: string; status: string }[] }).results;
    expect(results.map((r) => [r.type, r.status])).toEqual(ALL_TYPES.map((t) => [t, "sent"]));
    expect(sent).toHaveLength(ALL_TYPES.length);
    for (const message of sent) {
      expect(message.to).toBe(ADMIN);
      expect(JSON.stringify(message)).not.toContain(REAL_CUSTOMER_EMAIL);
      expect(JSON.stringify(message)).not.toContain(REAL_CUSTOMER_NAME);
      for (const part of [message.html, message.text]) {
        // Open pixels, tracked clicks, scanner traps and card-update links.
        expect(part, message.subject).not.toContain(`${ORIGIN}/e/`);
        expect(part, message.subject).not.toContain(`${ORIGIN}/p/`);
      }
    }
    expect(withoutLogs(tableCounts(sqlite))).toEqual(before);
  });

  it("customer mail carries the merchant's sender name and Reply-To; merchant notices carry none", async () => {
    const { keys } = await seed();
    await post(keys.admin, "/emails/send", {
      types: ["recovery_day3", "winback_step1", "recovery_notification"],
      account_id: MERCHANT,
    });
    const [dunning, winback, notice] = sent;
    for (const message of [dunning, winback]) {
      expect(message.from.name).toBe(SENDER_NAME);
      expect(message.replyTo).toBe(REPLY_TO);
      expect(message.headers?.["List-Unsubscribe"]).toMatch(new RegExp(`^<${ORIGIN}/u/`));
    }
    expect(notice.from.name).toBe("Foxhound");
    expect(notice.replyTo).toBeUndefined();
  });

  it("each send leaves an admin_audit_log row naming the acting admin, the type and the merchant", async () => {
    const { db, keys } = await seed();
    await post(keys.admin, "/emails/send", {
      types: ["recovery_day1", "sign_in_link"],
      account_id: MERCHANT,
      to: TEST_INBOX,
    });
    const rows = (await db.select().from(adminAuditLog)).filter(
      (r) => r.action === "email.test_send",
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.actorEmail).toBe(ADMIN);
      expect(row.targetEmail).toBe(TEST_INBOX);
      expect((row.metadata as { accountId: string }).accountId).toBe(MERCHANT);
    }
    expect(rows.map((r) => (r.metadata as { type: string }).type).sort()).toEqual([
      "recovery_day1",
      "sign_in_link",
    ]);
  });

  it("a suppressed test inbox is reported, not sent to, for customer mail", async () => {
    const { sqlite, keys } = await seed();
    sqlite
      .prepare(
        "INSERT INTO email_suppressions (id, email, token, reason, suppressed_at) VALUES ('s1', ?, 't', 'unsubscribe', ?)",
      )
      .run(ADMIN, NOW.getTime());
    const { json } = await post(keys.admin, "/emails/send", {
      types: ["recovery_day1"],
      account_id: MERCHANT,
    });
    const results = (json.data as { results: { status: string }[] }).results;
    expect(results.map((r) => r.status)).toEqual(["suppressed"]);
    expect(sent).toEqual([]);
  });
});
