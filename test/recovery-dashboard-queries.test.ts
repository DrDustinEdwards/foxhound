import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { failedPayments, recoverySteps } from "~/db/schema";

import { DEMO_ACCOUNT_ID } from "~/lib/demo/constants";
import { seedDemoAccount } from "~/lib/demo/seed";
import {
  listBillableRecoveredForRoi,
  listExecutedEmailSteps,
  listUpcomingSteps,
  listRecoveredWithFailureContext,
} from "~/lib/recovery/dashboard-queries.server";
import { listExecutedRecoverySteps } from "~/lib/recovery/step-queries.server";

import { createInMemoryDb } from "./helpers/inmemory-db";

const now = new Date("2026-07-21T00:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

async function seededDb() {
  const { db } = createInMemoryDb();
  await seedDemoAccount(db, now);
  return db;
}

describe("listBillableRecoveredForRoi", () => {
  it("excludes stripe_baseline recoveries (the free line, never billed)", async () => {
    const db = await seededDb();
    const billable = await listBillableRecoveredForRoi(db, DEMO_ACCOUNT_ID, now.getTime(), null);
    const allRecovered = await listRecoveredWithFailureContext(db, DEMO_ACCOUNT_ID, null);
    expect(billable.length).toBeLessThan(allRecovered.length);
  });
});

describe("listExecutedEmailSteps", () => {
  it("counts an email only when it mailed the customer", async () => {
    const db = await seededDb();
    const sent = await listExecutedEmailSteps(db, DEMO_ACCOUNT_ID);
    expect(sent.length).toBeGreaterThan(4);
    const steps = await db
      .select({ id: recoverySteps.id })
      .from(recoverySteps)
      .innerJoin(failedPayments, eq(failedPayments.id, recoverySteps.failedPaymentId))
      .where(
        sql`${recoverySteps.accountId} = ${DEMO_ACCOUNT_ID} and ${recoverySteps.stepType} like 'email_%' and ${recoverySteps.result} = 'email_sent' and ${failedPayments.isRenewalNoise} = 0`,
      )
      .orderBy(recoverySteps.id)
      .limit(4);
    expect(steps).toHaveLength(4);
    // A failed send, one held because the account's emails are off, and a canceled one mailed no one. A step
    // that ran and has no result yet still counts.
    const results = ["email_failed", "email_skipped_sends_off", "cancelled", null];
    for (const [i, result] of results.entries()) {
      await db.update(recoverySteps).set({ result }).where(eq(recoverySteps.id, steps[i].id));
    }
    expect(await listExecutedEmailSteps(db, DEMO_ACCOUNT_ID)).toHaveLength(sent.length - 3);
  });
});

describe("the sequences page's rows", () => {
  it("carry one stored body per card, the newest step's", async () => {
    const db = await seededDb();
    await db.update(recoverySteps).set({ aiSubject: "S", aiBodyHtml: "<p>B</p>" });
    const rows = await listExecutedRecoverySteps(db, DEMO_ACCOUNT_ID);
    const cards = new Map<string, typeof rows>();
    for (const row of rows) {
      const key = `${row.declineCategory} ${row.stepType}`;
      cards.set(key, [...(cards.get(key) ?? []), row]);
    }
    expect(rows.length).toBeGreaterThan(cards.size);
    for (const card of cards.values()) {
      const withBody = card.filter((r) => r.aiBodyHtml !== null);
      expect(withBody).toHaveLength(1);
      expect(withBody[0].executedAt.getTime()).toBe(
        Math.max(...card.map((r) => r.executedAt.getTime())),
      );
    }
  });
});

describe("the click rates count human clicks only", () => {
  it("a click marked suspect reads as no click, in the dashboard's and the sequences page's rows", async () => {
    const db = await seededDb();
    const [step] = await db
      .select({ id: recoverySteps.id })
      .from(recoverySteps)
      .innerJoin(failedPayments, eq(failedPayments.id, recoverySteps.failedPaymentId))
      .where(
        sql`${recoverySteps.accountId} = ${DEMO_ACCOUNT_ID} and ${recoverySteps.stepType} like 'email_%' and ${recoverySteps.result} = 'email_sent' and ${failedPayments.isRenewalNoise} = 0`,
      )
      .limit(1);
    const clickedAt = new Date("2026-07-20T00:00:00.000Z");
    const clickOf = async () => {
      const emails = await listExecutedEmailSteps(db, DEMO_ACCOUNT_ID);
      const executed = await listExecutedRecoverySteps(db, DEMO_ACCOUNT_ID);
      const row = executed.find((r) => r.id === step.id);
      return {
        dashboard: emails.filter((r) => r.clickedAt?.getTime() === clickedAt.getTime()).length,
        sequences: row?.clickedAt ?? null,
      };
    };

    await db
      .update(recoverySteps)
      .set({ clickedAt, clickSuspectReason: null })
      .where(eq(recoverySteps.id, step.id));
    expect(await clickOf()).toEqual({ dashboard: 1, sequences: clickedAt });

    await db
      .update(recoverySteps)
      .set({ clickSuspectReason: "too_fast" })
      .where(eq(recoverySteps.id, step.id));
    expect(await clickOf()).toEqual({ dashboard: 0, sequences: null });
  });
});

describe("listUpcomingSteps", () => {
  it("lists only what the cron would send: a recovered payment's step or a resulted one drops out", async () => {
    const db = await seededDb();
    const WIDE = 365 * DAY_MS;
    const before = await listUpcomingSteps(db, DEMO_ACCOUNT_ID, now.getTime(), WIDE);
    expect(before.length).toBeGreaterThan(1);
    const [first, second] = before;
    await db.update(recoverySteps).set({ result: "skipped" }).where(eq(recoverySteps.id, first.id));
    const owner = await db
      .select({ id: recoverySteps.failedPaymentId })
      .from(recoverySteps)
      .where(eq(recoverySteps.id, second.id));
    await db
      .update(failedPayments)
      .set({ status: "recovered" })
      .where(eq(failedPayments.id, owner[0].id));
    const after = await listUpcomingSteps(db, DEMO_ACCOUNT_ID, now.getTime(), WIDE);
    expect(after.map((r) => r.id)).not.toContain(first.id);
    expect(after.map((r) => r.id)).not.toContain(second.id);
  });
});
