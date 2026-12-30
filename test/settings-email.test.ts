import type Database from "better-sqlite3";
import { oauthConnection } from "./helpers/connection";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SENDER_NAME_MAX_LENGTH } from "~/lib/settings/sender-name";

import { merchantContext } from "./helpers/merchant-context";
import { addAccount, addConnection } from "./helpers/seed";
import { createInMemoryDb } from "./helpers/inmemory-db";

interface SentMessage {
  from: { email: string; name: string };
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
}

const harness = vi.hoisted(() => ({ db: null as unknown, sent: [] as SentMessage[] }));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const { action, loader } = await import("~/routes/app/settings/email");
const { buildEmailMessage } = await import("~/lib/email/send");
const { toEmailContext } = await import("~/lib/cron/due-steps");
const { buildRecoveryEmailJob } = await import("~/lib/engine/execute-step");
const { EMAIL_FROM_ADDRESS } = await import("~/lib/email/constants");

const BASE = "https://foxhoundapp.test";
const ACCOUNT = "acct_1";
const OTHER = "acct_other";
const USER_EMAIL = "owner@acme.test";

let sqlite: Database.Database;
let env: Env;

function makeEnv(over: Record<string, unknown> = {}): Env {
  return {
    ENCRYPTION_KEY: "ab".repeat(32),
    BETTER_AUTH_URL: BASE,
    EMAIL: {
      send: async (m: SentMessage) => {
        harness.sent.push(m);
        return { id: "msg_1" };
      },
    },
    ...over,
  } as unknown as Env;
}

beforeEach(() => {
  const made = createInMemoryDb();
  sqlite = made.sqlite;
  harness.db = made.db;
  harness.sent = [];
  env = makeEnv();
  addAccount(sqlite, { id: ACCOUNT });
  addAccount(sqlite, { id: OTHER, name: "Someone else" });
});

function seedConnection({
  id,
  accountId = ACCOUNT,
  ...values
}: {
  id: string;
  accountId?: string;
  senderName?: string;
  replyToEmail?: string;
  disconnectedAt?: Date;
}): void {
  addConnection(sqlite, { id, accountId, stripeAccessToken: null, ...values });
}

function connectionRow(id: string) {
  return sqlite
    .prepare(
      "SELECT sender_name AS senderName, reply_to_email AS replyTo FROM stripe_connections WHERE id = ?",
    )
    .get(id) as { senderName: string | null; replyTo: string | null };
}

const ctx = merchantContext({ accountId: ACCOUNT, env: () => env });
const memberCtx = merchantContext({ accountId: ACCOUNT, env: () => env, role: "member" });

async function post(
  fields: Record<string, string>,
  context = ctx,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const res = (await action({
    context,
    request: new Request(`${BASE}/settings/email`, { method: "POST", body: form }),
    params: {},
  } as never)) as unknown as { data: Record<string, unknown>; init?: { status?: number } };
  return { status: res.init?.status ?? 200, body: res.data };
}

describe("sender settings", () => {
  beforeEach(() => seedConnection({ id: "c1" }));

  it("saves the sender name and the trimmed reply-to on the connection", async () => {
    const res = await post({
      _action: "sender",
      connectionId: "c1",
      senderName: "Acme",
      replyToEmail: "  help@acme.test ",
    });
    expect(res.body).toEqual({ action: "sender", ok: true });
    expect(connectionRow("c1")).toEqual({ senderName: "Acme", replyTo: "help@acme.test" });
  });

  it("lets only the owner choose the page customers are sent to for a new card", async () => {
    const page = () =>
      sqlite
        .prepare("SELECT update_page_url FROM stripe_connections WHERE id = 'c1'")
        .pluck()
        .get();
    const sender = { _action: "sender", connectionId: "c1", senderName: "Acme" };
    await post({ ...sender, updatePageUrl: "https://acme.example/billing" });

    const refused = await post(
      { ...sender, senderName: "Changed", updatePageUrl: "https://look-alike.example/card" },
      memberCtx,
    );
    expect(refused.status).toBe(403);
    expect(refused.body.field).toBe("updatePageUrl");
    expect(connectionRow("c1").senderName).toBe("Acme");

    // The member's own form leaves the field out, and the rest of it saves.
    expect((await post({ ...sender, senderName: "Changed" }, memberCtx)).status).toBe(200);
    expect(connectionRow("c1").senderName).toBe("Changed");
    expect(page()).toBe("https://acme.example/billing");
  });

  it("refuses a connection on another account and writes nothing", async () => {
    seedConnection({ id: "c_theirs", accountId: OTHER, senderName: "Theirs" });
    const res = await post({ _action: "sender", connectionId: "c_theirs", senderName: "Hijacked" });
    expect(res.status).toBe(400);
    expect(connectionRow("c_theirs").senderName).toBe("Theirs");
  });

  it("names the refused field: a too-long name, a bad reply-to, or a missing connection", async () => {
    const long = await post({
      _action: "sender",
      connectionId: "c1",
      senderName: "x".repeat(SENDER_NAME_MAX_LENGTH + 1),
    });
    expect(long.status).toBe(400);
    expect(long.body).toMatchObject({ field: "senderName" });

    const reply = await post({
      _action: "sender",
      connectionId: "c1",
      senderName: "Acme",
      replyToEmail: "not an address",
    });
    expect(reply.status).toBe(400);
    expect(reply.body).toMatchObject({ field: "replyToEmail" });

    const none = await post({ _action: "sender", connectionId: "", senderName: "Acme" });
    expect(none.status).toBe(400);
    expect(none.body.field).toBeUndefined();
    expect(String(none.body.error)).toContain("Connect Stripe");
    expect(connectionRow("c1")).toEqual({ senderName: null, replyTo: null });
  });

  it("the loader hands the form the primary live connection, never a disconnected one", async () => {
    sqlite.prepare("DELETE FROM stripe_connections").run();
    // Disconnecting leaves is_primary set; the loader must not hand back a severed connection.
    seedConnection({ id: "c_gone", senderName: "Old", disconnectedAt: new Date(500) });
    const loaded = (await loader({
      context: ctx,
      request: new Request(`${BASE}/settings/email`),
      params: {},
    } as never)) as { connectionId: string | null; senderName: string };
    expect(loaded.connectionId).toBeNull();
    expect(loaded.senderName).toBe("");
  });

  it("the saved name becomes the From header, and the 'your subscription' body fallback never does", () => {
    const row = {
      stepId: "s1",
      stepType: "email",
      stepNumber: 1,
      accountId: ACCOUNT,
      failedPaymentId: "fp1",
      scheduledAt: new Date(0),
      nextRetryAt: null,
      attemptCount: 0,
      customBody: null,
      aiSubject: null,
      aiBodyHtml: null,
      invoiceId: "in_1",
      amountCents: 9900,
      currency: "usd",
      customerEmail: "c@acme.test",
      declineCategory: "soft",
      connection: oauthConnection("tok"),
      merchantName: null as string | null,
      brandVoice: null,
    };
    const fromHeaderFor = (merchantName: string | null) => {
      const job = buildRecoveryEmailJob(
        toEmailContext({ ...row, merchantName } as never),
        { subject: "s", bodyHtml: "<p>b</p>" },
        {
          unsubscribeToken: "tok",
          physicalAddress: "1 Test Way",
          openUrl: "https://x/o",
          honeypotUrl: "https://x/h",
        },
      );
      return buildEmailMessage(job, BASE).from;
    };
    expect(toEmailContext({ ...row } as never).merchantName).toBe("your subscription");
    expect(fromHeaderFor(null).name).not.toContain("your subscription");
    expect(fromHeaderFor("Alex from Acme")).toEqual({
      email: EMAIL_FROM_ADDRESS,
      name: "Alex from Acme",
    });
    // Parentheses in an unquoted display name are an RFC 5322 comment: the binding refused
    // "E2E Test (exempt) <...>" with "Invalid email user". The name travels as a structured field instead.
    expect(fromHeaderFor("E2E Test (exempt)")).toEqual({
      email: EMAIL_FROM_ADDRESS,
      name: "E2E Test (exempt)",
    });
  });
});

describe("send test email", () => {
  beforeEach(() =>
    seedConnection({ id: "c1", senderName: "Alex from Acme", replyToEmail: "help@acme.test" }),
  );

  it("sends one preview to the session user, from the saved sender name, and logs it", async () => {
    const res = await post({ _action: "test-email" });

    expect(res.body).toEqual({ action: "test-email", ok: true, status: "sent" });
    expect(harness.sent).toHaveLength(1);
    const m = harness.sent[0];
    expect(m.to).toBe(USER_EMAIL);
    expect(m.from).toEqual({ email: EMAIL_FROM_ADDRESS, name: "Alex from Acme" });
    expect(m.replyTo).toBe("help@acme.test");
    expect(m.subject.startsWith("[PREVIEW] ")).toBe(true);
    const rows = sqlite.prepare("SELECT status FROM email_sends WHERE account_id = ?").all(ACCOUNT);
    expect(rows).toEqual([{ status: "sent" }]);
  });

  it("a suppressed address sends nothing and says so", async () => {
    sqlite
      .prepare(
        "INSERT INTO email_suppressions (id, email, token, reason, suppressed_at) VALUES ('s1', ?, 't', 'bounce', 2000)",
      )
      .run(USER_EMAIL);
    const out = await post({ _action: "test-email" });
    expect(out.body).toMatchObject({ ok: false, status: "suppressed" });
    expect(harness.sent).toHaveLength(0);
  });
});

describe("the Email your customers switch", () => {
  function liveSends(id: string): number {
    return (
      sqlite.prepare("SELECT live_sends_enabled AS v FROM accounts WHERE id = ?").get(id) as {
        v: number;
      }
    ).v;
  }

  it("turns customer email on and off for this account only", async () => {
    const on = await post({ _action: "features", liveSendsEnabled: "on" });
    expect(on.body.ok).toBe(true);
    expect(liveSends(ACCOUNT)).toBe(1);
    expect(liveSends(OTHER)).toBe(0);
    const loaded = await loader({
      context: ctx,
      request: new Request(`${BASE}/settings/email`),
      params: {},
    } as never);
    expect(loaded.liveSendsEnabled).toBe(true);

    await post({ _action: "features" });
    expect(liveSends(ACCOUNT)).toBe(0);
  });
});

describe("the failed one-time payments switch", () => {
  function oneTime(id: string): number {
    return (
      sqlite.prepare("SELECT one_time_emails_enabled AS v FROM accounts WHERE id = ?").get(id) as {
        v: number;
      }
    ).v;
  }

  function load() {
    return loader({
      context: ctx,
      request: new Request(`${BASE}/settings/email`),
      params: {},
    } as never);
  }

  it("is on for a new account", async () => {
    expect(oneTime(ACCOUNT)).toBe(1);
    expect((await load()).oneTimeEmailsEnabled).toBe(true);
  });

  it("reads an absent field as off, then turns back on, for this account only", async () => {
    const off = await post({ _action: "features", liveSendsEnabled: "on" });
    expect(off.body.ok).toBe(true);
    expect(oneTime(ACCOUNT)).toBe(0);
    expect(oneTime(OTHER)).toBe(1);
    expect((await load()).oneTimeEmailsEnabled).toBe(false);

    const on = await post({ _action: "features", oneTimeEmailsEnabled: "on" });
    expect(on.body.ok).toBe(true);
    expect(oneTime(ACCOUNT)).toBe(1);
    expect(oneTime(OTHER)).toBe(1);
    expect((await load()).oneTimeEmailsEnabled).toBe(true);
  });
});
