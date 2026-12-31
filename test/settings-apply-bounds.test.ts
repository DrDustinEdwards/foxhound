import { describe, expect, it, vi } from "vitest";

import { applyAlertCreate, MAX_ALERTS } from "~/lib/settings/apply-alerts.server";
import { applyIntelligenceContext, applyNotificationSettings } from "~/lib/settings/apply.server";

import { addAccount } from "./helpers/seed";
import { createInMemoryDb } from "./helpers/inmemory-db";

// The settings appliers refuse a non-single notification address and over-long free text, and read a money
// threshold in the account's currency.
const env = { ENCRYPTION_KEY: "ab".repeat(32) } as unknown as Env;

describe("settings bounds", () => {
  it("refuses a notification email carrying a second header", async () => {
    const { db } = createInMemoryDb();
    const result = await applyNotificationSettings(env, db, "acct_1", {
      notificationEmail: "owner@example.com\r\nBcc: someone@example.com",
    });
    expect(result.ok).toBe(false);
  });

  it.each([
    ["usd", "5000", 500_000],
    ["jpy", "5000", 5_000],
  ])(
    "stores a %s money threshold of %s in the account currency's minor unit",
    async (currency, threshold, stored) => {
      const { db, sqlite } = createInMemoryDb();
      addAccount(sqlite, { currency });
      const result = await applyAlertCreate(
        db,
        "acct_1",
        { metric: "mrr_at_risk_cents", direction: "above", threshold },
        new Date("2026-11-23T00:00:00Z"),
      );
      expect(result.ok ? result.state.thresholdValue : null).toBe(stored);
    },
  );

  it("refuses an unknown alert channel rather than sending it by email", async () => {
    const { db } = createInMemoryDb();
    const result = await applyAlertCreate(
      db,
      "acct_1",
      { metric: "active_sequences", direction: "above", threshold: "1", channel: "sms" },
      new Date("2026-11-23T00:00:00Z"),
    );
    expect(result).toEqual({ ok: false, error: "Choose a channel: email or Slack." });
  });

  it("keeps no trace of an alert its own batch removed at the limit", async () => {
    const { db, sqlite } = createInMemoryDb();
    addAccount(sqlite, {});
    const batch = db.batch.bind(db);
    // Other creates fill the account between this one's count and its insert.
    vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      for (let i = 0; i < MAX_ALERTS; i++)
        sqlite
          .prepare(
            "INSERT INTO alerts (id, account_id, metric, threshold_value, direction, channel, enabled, created_at) VALUES (?, 'acct_1', 'active_sequences', 1, 'above', 'email', 1, 1)",
          )
          .run(`al_${i}`);
      return batch(statements);
    });
    const result = await applyAlertCreate(
      db,
      "acct_1",
      { metric: "active_sequences", direction: "above", threshold: "1" },
      new Date("2026-11-23T00:00:00Z"),
      { apiKeyId: "k", tool: "t", now: new Date("2026-11-23T00:00:00Z") },
    );
    expect(result.ok).toBe(false);
    expect(sqlite.prepare("SELECT count(*) AS n FROM mcp_writes").get()).toEqual({ n: 0 });
  });

  it("writes only the business fields it was sent, though another save landed since its read", async () => {
    const { db, sqlite } = createInMemoryDb();
    addAccount(sqlite, { merchantIndustry: "old", primaryCustomerType: "old" });
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      sqlite.exec("UPDATE accounts SET primary_customer_type = 'theirs'");
      return batch(statements);
    });
    await applyIntelligenceContext(db, "acct_1", { merchantIndustry: "mine" });
    expect(
      sqlite.prepare("SELECT merchant_industry, primary_customer_type FROM accounts").get(),
    ).toEqual({ merchant_industry: "mine", primary_customer_type: "theirs" });
  });

  it("refuses an alert label of a megabyte", async () => {
    const { db } = createInMemoryDb();
    const result = await applyAlertCreate(
      db,
      "acct_1",
      {
        metric: "active_sequences",
        direction: "above",
        threshold: "10",
        label: "x".repeat(1_000_000),
      },
      new Date("2026-11-23T00:00:00Z"),
    );
    expect(result.ok).toBe(false);
  });
});
