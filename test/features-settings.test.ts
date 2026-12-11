import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { authContext } from "~/lib/auth/context";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

import { createInMemoryDb } from "./helpers/inmemory-db";

// The two email toggles (NULL is ON) and their crons: the save writes only its two columns, to its own
// account, and OFF skips each cron.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  emailJobs: [] as Record<string, unknown>[],
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/email/dispatch", () => ({
  // The gates are processEmailJob's to read, and it is stubbed here.
  SendGates: { read: async () => ({}) },
  processEmailJob: async (_env: unknown, job: Record<string, unknown>) => {
    harness.emailJobs.push(job);
    return { status: "sent" };
  },
}));

const { buildFeatureSettingsUpdate } = await import("~/lib/settings/persist.server");
const { runWinbackSends } = await import("~/lib/cron/winback");
const { sendExpiringCardAlerts } = await import("~/lib/cron/expiring-cards");
// The two switches are on /settings/email since 2026-10-29 (once /settings/features).
const featuresRoute = await import("~/routes/app/settings/email");

const ACCOUNT = "acct_1";
const NOW = new Date("2026-11-02T12:00:00Z");
const DUE = new Date("2026-11-02T11:00:00Z");
const env = {
  ENCRYPTION_KEY: "ab".repeat(32),
  BETTER_AUTH_URL: "https://foxhoundapp.test",
} as unknown as Env;

let sqlite: Database.Database;
let db: ReturnType<typeof createInMemoryDb>["db"];

/** The route's own context, so tests drive the page rather than the builder underneath it. */
function routeContext(accountId = ACCOUNT) {
  return {
    get(key: unknown) {
      if (key === cloudflareContext) return { env, ctx: {} as ExecutionContext };
      if (key === authContext) return { email: "owner@acme.test", membership: { accountId } };
      throw new Error("unexpected context key");
    },
  } as never;
}

beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  harness.db = db;
  harness.emailJobs = [];
  sqlite
    .prepare(
      "INSERT INTO accounts (id, name, created_at, processing_paused, live_sends_enabled) VALUES (?, 'Acme', 1000, 0, 1)",
    )
    .run(ACCOUNT);
  sqlite
    .prepare(
      "INSERT INTO stripe_connections (id, account_id, stripe_user_id, is_primary, stripe_access_token, sender_name, connected_at, created_at) VALUES ('c1', ?, 'acct_s', 1, 'cipher', 'Teamflow', 1000, 1000)",
    )
    .run(ACCOUNT);
});

function toggles() {
  return sqlite
    .prepare(
      "SELECT winback_notifications_enabled AS winback, expiring_card_notifications_enabled AS expiring, digest_enabled AS digest, slack_notifications_enabled AS slack, recovery_notifications_enabled AS recovery FROM accounts WHERE id = ?",
    )
    .get(ACCOUNT) as Record<string, unknown>;
}

async function save(winback: boolean, expiring: boolean): Promise<void> {
  await buildFeatureSettingsUpdate(db, ACCOUNT, {
    winbackNotificationsEnabled: winback,
    expiringCardNotificationsEnabled: expiring,
  });
}

function seedWinbackStep(): void {
  sqlite
    .prepare(
      "INSERT INTO win_back_sequences (id, account_id, stripe_customer_id, stripe_subscription_id, customer_email, plan_name, amount_cents, currency, status, created_at, stripe_connection_id) VALUES ('wb_1', ?, 'cus_1', 'sub_1', 'b@a.test', 'Pro', 4900, 'usd', 'active', 1000, 'c1')",
    )
    .run(ACCOUNT);
  sqlite
    .prepare(
      "INSERT INTO win_back_steps (id, win_back_sequence_id, account_id, step_number, scheduled_at, attempt_count) VALUES ('st_1', 'wb_1', ?, 1, ?, 0)",
    )
    .run(ACCOUNT, DUE.getTime());
}

function seedExpiringAlert(): void {
  sqlite
    .prepare(
      "INSERT INTO expiring_card_alerts (id, account_id, stripe_customer_id, customer_email, expires_month, expires_year, created_at, stripe_connection_id) VALUES ('al_1', ?, 'cus_1', 'b@a.test', 12, 2026, 1000, 'c1')",
    )
    .run(ACCOUNT);
}

function stepResult(): string | null {
  return (
    (
      sqlite.prepare("SELECT result FROM win_back_steps WHERE id = 'st_1'").get() as
        | { result: string | null }
        | undefined
    )?.result ?? null
  );
}

describe("the save writes its two columns and only those", () => {
  it("writes the one-time switch only when it is given, and leaves live sends alone", async () => {
    const read = () =>
      sqlite
        .prepare(
          "SELECT one_time_emails_enabled AS oneTime, live_sends_enabled AS live FROM accounts WHERE id = ?",
        )
        .get(ACCOUNT) as { oneTime: number; live: number };
    expect(read().oneTime).toBe(1);

    await save(true, true);
    expect(read().oneTime).toBe(1);

    await buildFeatureSettingsUpdate(db, ACCOUNT, {
      winbackNotificationsEnabled: true,
      expiringCardNotificationsEnabled: true,
      oneTimeEmailsEnabled: false,
    });
    expect(read()).toEqual({ oneTime: 0, live: 1 });

    await buildFeatureSettingsUpdate(db, ACCOUNT, {
      winbackNotificationsEnabled: true,
      expiringCardNotificationsEnabled: true,
      oneTimeEmailsEnabled: true,
    });
    expect(read()).toEqual({ oneTime: 1, live: 1 });
  });

  it("writes no other notification column", async () => {
    sqlite
      .prepare(
        "UPDATE accounts SET digest_enabled = 1, slack_notifications_enabled = 1, recovery_notifications_enabled = 0 WHERE id = ?",
      )
      .run(ACCOUNT);

    await save(false, false);

    const row = toggles();
    expect(row.digest).toBe(1);
    expect(row.slack).toBe(1);
    expect(row.recovery).toBe(0);
  });
});

describe("OFF skips each cron", () => {
  it("win-back OFF stamps the step and sends nothing", async () => {
    seedWinbackStep();
    await save(false, true);

    const result = await runWinbackSends(env, NOW);

    expect(result).toEqual({ sent: 0, skipped: 1 });
    expect(harness.emailJobs).toEqual([]);
    expect(stepResult()).toBe("skipped_notifications_disabled");
  });

  it("expiring-card OFF stamps the alert and sends nothing", async () => {
    seedExpiringAlert();
    await save(true, false);

    const result = await sendExpiringCardAlerts(env, NOW);

    expect(result).toEqual({ sent: 0, skipped: 1 });
    expect(harness.emailJobs).toEqual([]);
  });
});

describe("the page loader and action", () => {
  it("the loader renders NULL as on", async () => {
    const result = (await featuresRoute.loader({ context: routeContext() } as never)) as {
      winbackNotificationsEnabled: boolean;
      expiringCardNotificationsEnabled: boolean;
    };

    expect(result.winbackNotificationsEnabled).toBe(true);
    expect(result.expiringCardNotificationsEnabled).toBe(true);
  });

  it("the action maps each field to its own column", async () => {
    // A checkbox posts its name only when checked, so this form turns win-back
    // ON and leaves expiring-card OFF.
    const form = new FormData();
    form.set("_action", "features");
    form.set("winbackNotificationsEnabled", "on");

    await featuresRoute.action({
      context: routeContext(),
      request: new Request("https://foxhoundapp.test/settings/email", {
        method: "POST",
        body: form,
      }),
    } as never);

    expect(toggles().winback).toBe(1);
    expect(toggles().expiring).toBe(0);
  });

  it("and the other field alone, so neither name is wired to both", async () => {
    const form = new FormData();
    form.set("_action", "features");
    form.set("expiringCardNotificationsEnabled", "on");

    await featuresRoute.action({
      context: routeContext(),
      request: new Request("https://foxhoundapp.test/settings/email", {
        method: "POST",
        body: form,
      }),
    } as never);

    expect(toggles().winback).toBe(0);
    expect(toggles().expiring).toBe(1);
  });
});

describe("the write is pinned to its own account", () => {
  it("a save on one account leaves another untouched", async () => {
    // With one account an unpinned UPDATE would hit the same row and prove nothing.
    sqlite
      .prepare(
        "INSERT INTO accounts (id, name, created_at, processing_paused, winback_notifications_enabled, expiring_card_notifications_enabled) VALUES ('acct_2', 'Other', 1000, 0, 1, 1)",
      )
      .run();

    await save(false, false);

    const other = sqlite
      .prepare(
        "SELECT winback_notifications_enabled AS winback, expiring_card_notifications_enabled AS expiring FROM accounts WHERE id = 'acct_2'",
      )
      .get() as Record<string, unknown>;
    expect(other.winback).toBe(1);
    expect(other.expiring).toBe(1);
  });
});
