import type Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import {
  disputes,
  emailSends,
  expiringCardAlerts,
  failedPayments,
  recoveredPayments,
  recoverySteps,
  winBackSequences,
} from "~/db/schema";
import { DAY_MS } from "~/lib/constants";
import { EVENT_TYPES, type EventType } from "~/lib/integrations/events";
import { readEventData, recentSubjects } from "~/lib/integrations/payload.server";
import { SKIPPED_TOO_OLD } from "~/lib/recovery/step-state";
import type { Db } from "~/db";

import { createInMemoryDb } from "./helpers/inmemory-db";
import { addTool } from "./helpers/integrations";
import { addAccount, addFailedPayment } from "./helpers/seed";

// The events are written by triggers (0121_integrations.sql). A later migration that rebuilds a table drops its
// triggers without a word, so each one is fired here, by the write that fires it in production.

let sqlite: Database.Database;
let db: Db;
const run = () => drizzle(sqlite);
const now = () => new Date();

beforeEach(() => {
  ({ sqlite, db } = createInMemoryDb());
  addAccount(sqlite);
});

const events = () =>
  sqlite.prepare("SELECT type, subject_id AS id FROM account_events ORDER BY rowid").all();
const deliveries = () =>
  sqlite.prepare("SELECT integration_id AS tool FROM event_deliveries ORDER BY tool").all();

const pay = (values: Partial<typeof failedPayments.$inferInsert> = {}) =>
  addFailedPayment(sqlite, { detectedAt: now(), ...values });

function dispute(values: Partial<typeof disputes.$inferInsert> = {}) {
  const row = {
    id: "dsp_1",
    accountId: "acct_1",
    stripeDisputeId: "dp_1",
    stripeChargeId: "ch_1",
    customerEmail: "buyer@example.test",
    amountCents: 4200,
    currency: "usd",
    reason: "product_not_received",
    status: "needs_response",
    state: "pending_review",
    createdAt: now(),
    ...values,
  };
  run().insert(disputes).values(row).run();
  return row.id;
}
const disputeTo = (state: string) =>
  run().update(disputes).set({ state }).where(eq(disputes.id, "dsp_1")).run();
const paymentTo = (status: string) =>
  run().update(failedPayments).set({ status }).where(eq(failedPayments.id, "fp_1")).run();
const recover = (at = now()) =>
  run()
    .insert(recoveredPayments)
    .values({
      accountId: "acct_1",
      failedPaymentId: "fp_1",
      recoveredAt: at,
      amountCents: 5000,
      currency: "usd",
      recoveryMethod: "email",
    })
    .run();

/** The write that makes each event, and the subject it names. */
const FIRED_BY: Record<EventType, { id: string; before?: () => void; write: () => void }> = {
  "payment.failed": { id: "fp_1", write: () => pay() },
  "payment.email_sent": {
    id: "fp_1",
    before: () => {
      pay();
      run()
        .insert(recoverySteps)
        .values({
          id: "step_1",
          accountId: "acct_1",
          failedPaymentId: "fp_1",
          stepType: "email_day1",
          scheduledAt: now(),
        })
        .run();
      run()
        .insert(emailSends)
        .values({
          accountId: "acct_1",
          recoveryStepId: "step_1",
          status: "pending",
          createdAt: now(),
        })
        .run();
    },
    write: () => run().update(emailSends).set({ status: "sent", sentAt: now() }).run(),
  },
  "payment.recovered": { id: "fp_1", before: () => pay(), write: () => recover() },
  "payment.unrecovered": {
    id: "fp_1",
    before: () => pay(),
    write: () => paymentTo("failed_unrecovered"),
  },
  "payment.stopped": { id: "fp_1", before: () => pay(), write: () => paymentTo("cancelled") },
  "dispute.opened": { id: "dsp_1", write: () => dispute() },
  "dispute.submitted": {
    id: "dsp_1",
    before: () => dispute(),
    write: () => disputeTo("submitted"),
  },
  "dispute.won": { id: "dsp_1", before: () => dispute(), write: () => disputeTo("resolved_won") },
  "dispute.lost": { id: "dsp_1", before: () => dispute(), write: () => disputeTo("resolved_lost") },
  "card.expiring": {
    id: "card_1",
    write: () =>
      run()
        .insert(expiringCardAlerts)
        .values({
          id: "card_1",
          accountId: "acct_1",
          stripeCustomerId: "cus_1",
          customerEmail: "buyer@example.test",
          expiresMonth: 1,
          expiresYear: 2030,
          createdAt: now(),
        })
        .run(),
  },
  "customer.won_back": {
    id: "wb_1",
    before: () =>
      run()
        .insert(winBackSequences)
        .values({
          id: "wb_1",
          accountId: "acct_1",
          stripeCustomerId: "cus_1",
          stripeSubscriptionId: "sub_1",
          customerEmail: "buyer@example.test",
          status: "active",
          createdAt: now(),
        })
        .run(),
    write: () => run().update(winBackSequences).set({ reactivatedAt: now() }).run(),
  },
};

describe("each change writes its event, once, for the tools listening", () => {
  it.each(EVENT_TYPES)("%s", async (type) => {
    const { id, before, write } = FIRED_BY[type];
    before?.();
    await addTool(sqlite, { events: [type] });
    write();
    expect(events()).toEqual([{ type, id }]);
    expect(deliveries()).toEqual([{ tool: "int_1" }]);

    const data = await readEventData(db, "acct_1", "https://foxhoundapp.test", type, id);
    expect(data).toMatchObject({ id, customer: { email: "buyer@example.test" } });
    expect(data!.url).toMatch(/^https:\/\/foxhoundapp\.test\/open\?account=acct_1&to=/);
    if (type === "payment.recovered")
      expect(data).toMatchObject({ recovered: { amount: 5000, amount_text: "$50.00" } });
    // Another account cannot read it.
    expect(await readEventData(db, "acct_2", "https://foxhoundapp.test", type, id)).toBeNull();
  });

  it("the same write again says nothing new", async () => {
    pay();
    await addTool(sqlite);
    paymentTo("cancelled");
    paymentTo("cancelled");
    expect(events()).toHaveLength(1);
  });

  it("setup finds the account's own newest rows", async () => {
    pay();
    pay({ id: "fp_noise", isRenewalNoise: true });
    dispute({ state: "resolved_won", resolvedAt: new Date(5000) });
    const ids = async (type: EventType) =>
      (await recentSubjects(db, "acct_1", type, 3)).map((s) => s.id);
    expect(await ids("payment.failed")).toEqual(["fp_1"]);
    expect(await ids("payment.recovered")).toEqual([]);
    expect(await recentSubjects(db, "acct_1", "dispute.won", 3)).toEqual([
      { id: "dsp_1", at: new Date(5000) },
    ]);
    expect(await ids("dispute.lost")).toEqual([]);
    expect(await recentSubjects(db, "acct_2", "payment.failed", 3)).toEqual([]);
  });
});

describe("nothing is written when nobody is told", () => {
  it("a step whose address was suppressed, or a payment closed for its age", async () => {
    FIRED_BY["payment.email_sent"].before!();
    // A one-time payment held behind another to the same customer, with no steps.
    pay({ id: "fp_2", status: "waiting" });
    await addTool(sqlite);
    run().update(emailSends).set({ status: "suppressed" }).run();
    run().update(recoverySteps).set({ result: SKIPPED_TOO_OLD }).run();
    run().update(failedPayments).set({ status: "failed_unrecovered" }).run();
    expect(events()).toEqual([]);
  });

  it("no tool, a tool that is off, one that only asks, one listening to something else, or another account's", async () => {
    addAccount(sqlite, { id: "acct_2" });
    await addTool(sqlite, { id: "off", disabledAt: now() });
    await addTool(sqlite, { id: "asks", events: null });
    await addTool(sqlite, { id: "other", events: ["payment.failed_later", "dispute.opened"] });
    await addTool(sqlite, { id: "theirs", accountId: "acct_2" });
    pay();
    expect(events()).toEqual([]);
  });

  it("a tool gets a delivery only for the types it asked for", async () => {
    await addTool(sqlite, { id: "a", events: ["payment.failed"] });
    await addTool(sqlite, { id: "b", events: ["dispute.opened"] });
    pay();
    expect(deliveries()).toEqual([{ tool: "a" }]);
  });

  it("the month of history read when Stripe is connected is not news, and neither is renewal noise", async () => {
    await addTool(sqlite);
    const old = new Date(Date.now() - 10 * DAY_MS);
    pay({ detectedAt: old });
    recover(old);
    dispute({ createdAt: old });
    pay({ id: "fp_noise", isRenewalNoise: true });
    expect(events()).toEqual([]);
  });
});
