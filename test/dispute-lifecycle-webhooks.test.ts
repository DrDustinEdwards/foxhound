import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";

import { getDisputeDetail } from "~/lib/disputes/queries.server";
import { buildDisputeTimeline } from "~/lib/disputes/timeline";

import { createInMemoryDb } from "./helpers/inmemory-db";

// Dispute updated, funds moved and warning_closed through processConnectedWebhook on the real schema.

const ACCOUNT_ID = "acc_lifecycle";
const CONNECTION_ID = "conn_lifecycle";
const NOW = new Date("2026-10-20T12:00:00.000Z");
const sec = (d: Date) => Math.floor(d.getTime() / 1000);
const DAY = 24 * 60 * 60 * 1000;

const harness = vi.hoisted(() => ({ db: null as unknown }));
const importDispute = vi.hoisted(() => vi.fn());

vi.mock("~/lib/disputes/manual-import.server", () => ({
  importDisputeFromStripe: (...args: unknown[]) => importDispute(...args),
}));

vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

vi.mock("~/lib/money/execute", async () => ({
  executeMoneyWrite: (await import("./helpers/inmemory-db")).moneyWriteOn(() => harness.db),
}));

const { processConnectedWebhook } = await import("~/lib/webhooks/process");
const schema = await import("~/db/schema");

function disputeEvent(
  id: string,
  type: string,
  created: Date,
  dispute: Partial<Stripe.Dispute> & Record<string, unknown>,
): Stripe.Event {
  return {
    id,
    type,
    created: sec(created),
    account: "acct_connected_lifecycle",
    data: {
      object: { id: "dp_1", object: "dispute", charge: "ch_1", currency: "usd", ...dispute },
    },
  } as unknown as Stripe.Event;
}

async function seed(opts: { withDispute: boolean; status?: string }) {
  const { db } = createInMemoryDb();
  harness.db = db;
  await db.insert(schema.accounts).values({ id: ACCOUNT_ID, name: "Lifecycle Co", createdAt: NOW });
  await db.insert(schema.stripeConnections).values({
    id: CONNECTION_ID,
    accountId: ACCOUNT_ID,
    stripeUserId: "acct_connected_lifecycle",
    stripeAccessToken: "encrypted:token",
    isPrimary: true,
    createdAt: NOW,
  });
  if (opts.withDispute) {
    await db.insert(schema.disputes).values({
      id: "dsp_1",
      accountId: ACCOUNT_ID,
      stripeDisputeId: "dp_1",
      stripeChargeId: "ch_1",
      amountCents: 5000,
      currency: "usd",
      reason: "general",
      status: opts.status ?? "needs_response",
      evidenceDeadline: new Date(NOW.getTime() + 7 * DAY),
      createdAt: NOW,
      state: "pending_review",
    });
  }
  return db;
}

async function readDispute(db: Awaited<ReturnType<typeof seed>>) {
  const [row] = await db.select().from(schema.disputes).where(eq(schema.disputes.id, "dsp_1"));
  return row!;
}

describe("charge.dispute.updated", () => {
  it("keeps status, deadline, evidence counts, amount and reason current, and an older update never wins", async () => {
    const db = await seed({ withDispute: true });
    const newDeadline = new Date(NOW.getTime() + 12 * DAY);
    const at = new Date(NOW.getTime() + DAY);
    const updated = disputeEvent("evt_upd_2", "charge.dispute.updated", at, {
      status: "under_review",
      amount: 4500,
      reason: "fraudulent",
      evidence_details: {
        due_by: sec(newDeadline),
        has_evidence: true,
        submission_count: 1,
      } as Stripe.Dispute.EvidenceDetails,
    });
    expect(await processConnectedWebhook({} as Env, updated, at)).toEqual({ status: "applied" });

    // An update Stripe created earlier, delivered late.
    const stale = disputeEvent(
      "evt_upd_1",
      "charge.dispute.updated",
      new Date(at.getTime() - 60_000),
      {
        status: "needs_response",
        amount: 5000,
        evidence_details: {
          due_by: sec(NOW),
          has_evidence: false,
          submission_count: 0,
        } as Stripe.Dispute.EvidenceDetails,
      },
    );
    expect(await processConnectedWebhook({} as Env, stale, at)).toEqual({ status: "applied" });

    const row = await readDispute(db);
    expect(row).toMatchObject({
      status: "under_review",
      evidenceDeadline: newDeadline,
      stripeHasEvidence: true,
      stripeSubmissionCount: 1,
      amountCents: 4500,
      reason: "fraudulent",
      // Billing state is charge.dispute.closed's alone.
      state: "pending_review",
      submittedAt: null,
      resolvedFeeCents: null,
    });
  });
});

describe("evidence the merchant's own system staged on the dispute at Stripe", () => {
  const update = (id: string, hours: number, evidence: object, submissions = 0) => {
    const at = new Date(NOW.getTime() + hours * 3_600_000);
    return processConnectedWebhook(
      {} as Env,
      disputeEvent(id, "charge.dispute.updated", at, {
        status: "needs_response",
        amount: 5000,
        reason: "general",
        evidence: evidence as Stripe.Dispute.Evidence,
        evidence_details: {
          due_by: sec(new Date(NOW.getTime() + 7 * DAY)),
          has_evidence: true,
          submission_count: submissions,
        } as Stripe.Dispute.EvidenceDetails,
      }),
      at,
    );
  };
  const shown = async (db: Awaited<ReturnType<typeof seed>>) =>
    (await getDisputeDetail(db, ACCOUNT_ID, "dsp_1"))!.evidence
      .map((e) => [e.fieldName, e.fieldValue, e.fromStripe])
      .sort();
  const withDraft = async () => {
    const db = await seed({ withDispute: true });
    await db.insert(schema.disputeEvidence).values({
      id: "ev_ours",
      disputeId: "dsp_1",
      accountId: ACCOUNT_ID,
      fieldName: "uncategorized_text",
      fieldValue: "Our draft",
      createdAt: NOW,
    });
    return db;
  };

  it("is shown in place of our draft, follows each change, and gives the draft back when cleared", async () => {
    const db = await withDraft();
    await update("evt_1", 1, { uncategorized_text: "Theirs", access_activity_log: "12 logins" });
    expect(await shown(db)).toEqual([
      ["access_activity_log", "12 logins", true],
      ["uncategorized_text", "Theirs", true],
    ]);

    await update("evt_2", 2, { uncategorized_text: "Theirs, edited", access_activity_log: null });
    expect(await shown(db)).toEqual([["uncategorized_text", "Theirs, edited", true]]);

    // Delivered late, so it changes nothing.
    await update("evt_late", 1.5, { uncategorized_text: "Stale" });
    expect(await shown(db)).toEqual([["uncategorized_text", "Theirs, edited", true]]);

    await update("evt_3", 3, { uncategorized_text: null });
    expect(await shown(db)).toEqual([["uncategorized_text", "Our draft", false]]);
  });

  it("is left alone once the response was approved or submitted", async () => {
    const submitted = await withDraft();
    await update("evt_sub", 1, { uncategorized_text: "What was submitted" }, 1);
    expect(await shown(submitted)).toEqual([["uncategorized_text", "Our draft", false]]);

    const approved = await withDraft();
    await approved.insert(schema.disputeApprovals).values({
      id: "ap_1",
      disputeId: "dsp_1",
      accountId: ACCOUNT_ID,
      evidenceVersionHash: "hash",
      approvedAt: NOW,
    });
    await update("evt_app", 1, { uncategorized_text: "Late" });
    expect(await shown(approved)).toEqual([["uncategorized_text", "Our draft", false]]);
  });
});

describe("charge.dispute.funds_withdrawn and funds_reinstated", () => {
  it("records each balance transaction once, even before intake has written the dispute", async () => {
    const db = await seed({ withDispute: false });
    const withdrawn = {
      id: "txn_w",
      object: "balance_transaction",
      amount: -5000,
      fee: 1500,
      currency: "usd",
      created: sec(NOW),
      reporting_category: "dispute",
    };
    const reinstated = {
      id: "txn_r",
      object: "balance_transaction",
      amount: 5000,
      fee: 0,
      currency: "usd",
      created: sec(new Date(NOW.getTime() + 20 * DAY)),
      reporting_category: "dispute_reversal",
    };
    const first = disputeEvent("evt_fw", "charge.dispute.funds_withdrawn", NOW, {
      status: "needs_response",
      balance_transactions: [withdrawn] as unknown as Stripe.BalanceTransaction[],
    });
    expect(await processConnectedWebhook({} as Env, first, NOW)).toEqual({ status: "applied" });
    expect(await processConnectedWebhook({} as Env, first, NOW)).toEqual({ status: "duplicate" });
    const second = disputeEvent("evt_fr", "charge.dispute.funds_reinstated", NOW, {
      status: "won",
      balance_transactions: [withdrawn, reinstated] as unknown as Stripe.BalanceTransaction[],
    });
    expect(await processConnectedWebhook({} as Env, second, NOW)).toEqual({ status: "applied" });

    const rows = await db.select().from(schema.disputeBalanceTransactions);
    expect(rows.map((r) => [r.kind, r.amountCents, r.feeCents, r.currency])).toEqual([
      ["withdrawn", -5000, 1500, "usd"],
      ["reinstated", 5000, 0, "usd"],
    ]);

    const labels = buildDisputeTimeline({
      createdAt: NOW,
      amountCents: 5000,
      currency: "usd",
      reason: "general",
      aiGeneratedAt: null,
      stagedAt: null,
      submittedAt: null,
      submittedBy: null,
      outcomeNotifiedAt: null,
      resolvedAt: null,
      state: "pending_review",
      funds: rows,
    }).map((i) => i.label);
    expect(labels).toContain(
      "Funds withdrawn by Stripe: $50.00, plus a $15.00 Stripe dispute fee.",
    );
    expect(labels).toContain("Funds reinstated by Stripe: $50.00.");
  });
});

describe("charge.dispute.closed before the dispute row exists", () => {
  it("is not claimed when Stripe cannot supply the dispute, so a retry resolves it later", async () => {
    importDispute.mockReset().mockResolvedValue({ status: "not_found" });
    const db = await seed({ withDispute: false });
    const closed = disputeEvent("evt_early_close", "charge.dispute.closed", NOW, { status: "won" });
    expect(await processConnectedWebhook({} as Env, closed, NOW)).toMatchObject({
      status: "error",
    });
    expect(await db.select().from(schema.webhookEvents)).toEqual([]);
  });
});

describe("charge.dispute.closed whose created event never reached this account", () => {
  it("reads the dispute from Stripe, creates the row and resolves it in the same delivery", async () => {
    const db = await seed({ withDispute: false });
    importDispute.mockReset().mockImplementation(async () => {
      await db.insert(schema.disputes).values({
        id: "dsp_1",
        accountId: ACCOUNT_ID,
        stripeDisputeId: "dp_1",
        stripeChargeId: "ch_1",
        amountCents: 5000,
        currency: "usd",
        reason: "general",
        status: "needs_response",
        evidenceDeadline: new Date(NOW.getTime() + 7 * DAY),
        createdAt: NOW,
        state: "pending_review",
      });
      return { status: "imported", disputeId: "dsp_1" };
    });
    const closed = disputeEvent("evt_lost_created", "charge.dispute.closed", NOW, {
      status: "lost",
    });
    expect(await processConnectedWebhook({} as Env, closed, NOW)).toEqual({ status: "applied" });
    expect(importDispute).toHaveBeenCalledWith(expect.anything(), ACCOUNT_ID, "dp_1", NOW);
    expect(await readDispute(db)).toMatchObject({ state: "resolved_lost", resolvedAt: NOW });
  });
});

describe("charge.dispute.closed as warning_closed", () => {
  it("closes the inquiry with no ruling and nothing billable", async () => {
    const db = await seed({ withDispute: true, status: "warning_needs_response" });
    const closed = disputeEvent("evt_closed", "charge.dispute.closed", NOW, {
      status: "warning_closed",
    });
    expect(await processConnectedWebhook({} as Env, closed, NOW)).toEqual({ status: "applied" });

    const row = await readDispute(db);
    expect(row).toMatchObject({
      state: "inquiry_closed",
      status: "warning_closed",
      resolvedAt: NOW,
      resolvedFeeCents: null,
      outcome: null,
    });

    // A late update does not reopen it.
    const late = disputeEvent(
      "evt_late",
      "charge.dispute.updated",
      new Date(NOW.getTime() + 1000),
      {
        status: "warning_under_review",
      },
    );
    await processConnectedWebhook({} as Env, late, NOW);
    expect((await readDispute(db)).state).toBe("inquiry_closed");
  });
});
