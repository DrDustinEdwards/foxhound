import { describe, expect, it } from "vitest";

import { applyAlertCreate } from "~/lib/settings/apply-alerts.server";
import { applyNotificationSettings } from "~/lib/settings/apply.server";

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
      sqlite
        .prepare(
          "INSERT INTO accounts (id, name, created_at, currency) VALUES ('acct_1', 'Acme', 1000, ?)",
        )
        .run(currency);
      const result = await applyAlertCreate(
        db,
        "acct_1",
        { metric: "mrr_at_risk_cents", direction: "above", threshold },
        new Date("2026-11-23T00:00:00Z"),
      );
      expect(result.ok ? result.state.thresholdValue : null).toBe(stored);
    },
  );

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
