import { base64url, sha256 } from "@dustinedwards/site-runtime/encoding";
import { readFileSync } from "node:fs";

import { refuseCrossSite } from "@dustinedwards/site-runtime/origin";
import Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";

import { createInMemoryDb } from "./helpers/inmemory-db";

// The Stripe App's backend answers only a call Stripe signed for the installing account's user, and says
// whether that account, in that mode, is linked to a Foxhound account.

const harness = vi.hoisted(() => ({
  db: null as unknown,
  shown: null as string | null,
  approvals: [] as { accountId: string; disputeId: string; approver: unknown }[],
  approval: { ok: true } as { ok: true } | { ok: false; error: string; status: 400 | 409 | 500 },
  backfills: [] as { stripeUserId: string; livemode: boolean }[],
}));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));
vi.mock("~/lib/money/execute", async () => ({
  executeMoneyWrite: (await import("./helpers/inmemory-db")).moneyWriteOn(() => harness.db),
}));
vi.mock("~/lib/stripe/connection-client", () => ({
  stripeForConnection: async () => null,
}));
// The history read is the sweep's and is proved by webhook-missed-events.test.ts; here only that confirm asks for it.
vi.mock("~/lib/webhooks/missed-events.server", () => ({
  readHistory: async (_env: Env, stripeUserId: string, livemode: boolean) => {
    harness.backfills.push({ stripeUserId, livemode });
  },
}));
// The submission itself (Stripe, the approval phases) is the dispute page's and is proved by its own tests.
vi.mock("~/lib/disputes/owner-approval.server", () => ({
  submitOwnerApproval: async (
    _db: unknown,
    _env: Env,
    accountId: string,
    detail: { dispute: { id: string } },
    approver: unknown,
    shown: string | null,
  ) => {
    harness.shown = shown;
    harness.approvals.push({ accountId, disputeId: detail.dispute.id, approver });
    return harness.approval;
  },
}));

const { stripeAppReply: reply, signedPayload } = await import("~/lib/stripe-app/api.server");
const stripeAppReply = (request: Request, env: Env, pathname: string) =>
  reply(request, env, pathname, (work) => void work);
const { issueClaimCode } = await import("~/lib/stripe-app/claims.server");
const { requestLink, requestOwnerClaim } = await import("~/lib/stripe-app/link.server");
const schema = await import("~/db/schema");
const { session, user } = await import("~/db");

const SECRET = "absec_test_secret";
const env = {
  STRIPE_APP_SECRET: SECRET,
  EMAIL_TOKEN_KEY: "a".repeat(64),
} as unknown as Env;
const PATH = "/api/stripe-app/status";
const caller = { userId: "usr_1", stripeAccountId: "acct_m", livemode: true };
const body = { livemode: true, user_id: "usr_1", account_id: "acct_m" };

/** The signature the app makes for one call: by `fields`' Stripe user, for one route and what it is about. */
async function signed(
  fields = caller,
  secret = SECRET,
  route = "status",
  object = "",
): Promise<string> {
  return Stripe.webhooks.generateTestHeaderStringAsync({
    payload: signedPayload(fields, route, object),
    secret,
  });
}

function post(json: unknown, signature: string, path = PATH): Request {
  return new Request(`https://foxhoundapp.com${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Stripe-Signature": signature,
    },
    body: JSON.stringify(json),
  });
}

/** A signed call to one route, as `fields`' Stripe user in its mode. */
async function ask(path: string, extra: object, fields = caller) {
  const url = `/api/stripe-app/${path}`;
  const json = { ...body, livemode: fields.livemode, user_id: fields.userId, ...extra };
  const { object_id, dispute_id } = extra as { object_id?: unknown; dispute_id?: unknown };
  const about = object_id ?? dispute_id;
  const signature = await signed(fields, SECRET, path, typeof about === "string" ? about : "");
  return stripeAppReply(post(json, signature, url), env, url);
}

async function seed() {
  const { db } = createInMemoryDb();
  harness.db = db;
  harness.approvals = [];
  harness.approval = { ok: true };
  const at = new Date("2026-11-30T00:00:00.000Z");
  await db.insert(schema.accounts).values({ id: "acc_1", name: "Acme", createdAt: at });
  await db.insert(schema.stripeConnections).values({
    id: "conn_1",
    accountId: "acc_1",
    stripeUserId: "acct_m",
    createdAt: at,
  });
}

describe("/api/stripe-app/*", () => {
  it("answers the null-origin preflight with open CORS", async () => {
    const res = await stripeAppReply(
      new Request(`https://foxhoundapp.com${PATH}`, { method: "OPTIONS" }),
      env,
      PATH,
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Access-Control-Allow-Headers")).toContain("Stripe-Signature");
  });

  it("refuses everything until the signing secret is set", async () => {
    const res = await stripeAppReply(post(body, await signed()), {} as Env, PATH);
    expect(res.status).toBe(503);
  });

  it("refuses a missing signature, another secret's signature, and fields that differ from the signed ones", async () => {
    await seed();
    expect((await stripeAppReply(post(body, ""), env, PATH)).status).toBe(401);
    expect(
      (await stripeAppReply(post(body, await signed(caller, "absec_other")), env, PATH)).status,
    ).toBe(401);
    const forged = { ...body, account_id: "acct_other" };
    expect((await stripeAppReply(post(forged, await signed()), env, PATH)).status).toBe(401);
    expect(
      (await stripeAppReply(post({ user_id: "usr_1" }, await signed()), env, PATH)).status,
    ).toBe(400);
  });

  it("says a linked account is linked, in its mode only, and carries no cookie", async () => {
    await seed();
    const res = await stripeAppReply(post(body, await signed()), env, PATH);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      linked: true,
      livemode: true,
      accountName: "Acme",
      accountId: "acc_1",
    });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("Set-Cookie")).toBeNull();

    const test = { ...caller, livemode: false };
    const testRes = await stripeAppReply(
      post({ ...body, livemode: false }, await signed(test)),
      env,
      PATH,
    );
    const unlinked = (await testRes.json()) as {
      linked: boolean;
      pendingEmail: string | null;
    };
    expect(unlinked.linked).toBe(false);
    expect(unlinked.pendingEmail).toBeNull();
  });

  it("attaches a waiting claim only on the app's signed confirm, and shows whose sign-in asked", async () => {
    await seed();
    const CONFIRM = "/api/stripe-app/confirm";
    // A Stripe account not yet linked in any mode.
    const test = { ...caller, stripeAccountId: "acct_s", livemode: false };
    // account_name is the unsigned detail the app adds on confirm.
    const testBody = { ...body, account_id: "acct_s", livemode: false, account_name: " Acme Co " };
    const verifier = "v".repeat(43);
    const confirm = async (code: string) =>
      stripeAppReply(
        post({ ...testBody, code, verifier }, await signed(test, SECRET, "confirm"), CONFIRM),
        env,
        CONFIRM,
      );
    expect((await confirm("anything")).status).toBe(409);

    await (harness.db as ReturnType<typeof createInMemoryDb>["db"])
      .insert(user)
      .values({ id: "u_1", name: "D", email: "d@example.com" });
    await requestLink(
      env,
      "u_1",
      null,
      { stripeAccountId: "acct_s", livemode: false },
      "sealed-tokens",
    );
    const waiting = await stripeAppReply(post(testBody, await signed(test)), env, PATH);
    expect(await waiting.json()).toMatchObject({
      linked: false,
      pendingEmail: "d@example.com",
    });

    const forged = await stripeAppReply(
      post(testBody, await signed(caller, SECRET, "confirm"), CONFIRM),
      env,
      CONFIRM,
    );
    expect(forged.status).toBe(401);
    // The signature the same Stripe user's status call carried does not confirm.
    const replayed = await stripeAppReply(
      post(testBody, await signed(test), CONFIRM),
      env,
      CONFIRM,
    );
    expect(replayed.status).toBe(401);
    // Nor does a confirm without the code the person who asked got by approving at /stripe-app/authorize.
    const code = await issueClaimCode(
      env,
      { stripeAccountId: "acct_s", livemode: false },
      "u_1",
      base64url(await sha256(verifier)),
    );
    const wrong = await confirm(`${code}x`);
    expect(wrong.status).toBe(409);
    expect(await wrong.json()).toEqual({ error: "wrong_code" });
    expect(harness.backfills).toEqual([]);
    const res = await confirm(code!);
    expect(res.status).toBe(200);
    // The history of the linked account is read once, before the answer.
    expect(harness.backfills).toEqual([{ stripeUserId: "acct_s", livemode: false }]);
    expect(await res.json()).toEqual({
      linked: true,
      livemode: false,
      accountName: "Acme Co (test)",
      accountId: expect.any(String),
    });
  });

  it("gives a linked account the console's headline figures, and refuses an unlinked one", async () => {
    await seed();
    const db = harness.db as ReturnType<typeof createInMemoryDb>["db"];
    const payment = (id: string, amountCents: number, currency: string, status: string) => ({
      id,
      accountId: "acc_1",
      stripeEventId: `evt_${id}`,
      stripeInvoiceId: `in_${id}`,
      stripeCustomerId: `cus_${id}`,
      customerEmail: `${id}@example.com`,
      amountCents,
      currency,
      declineCategory: "soft",
      status,
      detectedAt: new Date(),
      isRenewalNoise: false,
    });
    await db
      .insert(schema.failedPayments)
      .values([
        payment("fp_a", 4_200, "usd", "active"),
        payment("fp_r", 1_000, "eur", "recovered"),
      ]);
    await db.insert(schema.recoveredPayments).values({
      id: "rp_1",
      accountId: "acc_1",
      failedPaymentId: "fp_r",
      recoveredAt: new Date(),
      amountCents: 1_000,
      currency: "eur",
      recoveryMethod: "retry",
      attributionKind: "foxhound_retry",
    });
    const SUMMARY = "/api/stripe-app/summary";
    const res = await stripeAppReply(
      post(body, await signed(caller, SECRET, "summary"), SUMMARY),
      env,
      SUMMARY,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await res.json()).toEqual({
      livemode: true,
      recoveryOff: true,
      recoveredThisMonth: [{ currency: "eur", cents: 1_000 }],
      recoveryRatePct: 50,
      atRisk: [{ currency: "usd", cents: 4_200 }],
      activeSequenceCount: 1,
      openDisputeCount: 0,
      disputesDueSoonCount: 0,
      disputesDueSoonHours: 48,
    });

    await db.update(schema.accounts).set({ liveSendsEnabled: true });
    expect(await (await ask("summary", {})).json()).toMatchObject({ recoveryOff: false });

    const test = { ...caller, livemode: false };
    const unlinked = await stripeAppReply(
      post({ ...body, livemode: false }, await signed(test, SECRET, "summary"), SUMMARY),
      env,
      SUMMARY,
    );
    expect(unlinked.status).toBe(409);
    expect(await unlinked.json()).toEqual({ error: "not_linked" });
  });

  it("opens an invoice or customer panel only on a well-formed id, for a linked account", async () => {
    await seed();
    const inv = await ask("invoice", { object_id: "in_none" });
    expect(inv.status).toBe(200);
    expect(await inv.json()).toEqual({ recovery: null });
    const cus = await ask("customer", { object_id: "cus_none" });
    expect(await cus.json()).toEqual({ recoveries: [], disputes: [] });
    const pay = await ask("payment", { object_id: "pi_none" });
    expect(await pay.json()).toEqual({ recovery: null, disputes: [] });
    const charge = await ask("payment", { object_id: "ch_none" });
    expect(await charge.json()).toEqual({ recovery: null, disputes: [] });
    expect((await ask("payment", { object_id: "cus_1" })).status).toBe(400);

    expect((await ask("invoice", { object_id: "cus_x" })).status).toBe(400);
    expect((await ask("customer", {})).status).toBe(400);
    expect((await ask("customer", { object_id: `cus_${"x".repeat(300)}` })).status).toBe(400);
    const unlinked = await ask("invoice", { object_id: "in_1" }, { ...caller, livemode: false });
    expect(unlinked.status).toBe(409);
    expect(
      (await ask("customer", { object_id: "cus_1" }, { ...caller, livemode: false })).status,
    ).toBe(409);
  });

  it("answers 404 for a path it does not serve and 405 for a GET", async () => {
    // An Object.prototype name is no route either.
    for (const other of ["/api/stripe-app/nope", "/api/stripe-app/toString"]) {
      expect((await stripeAppReply(post(body, ""), env, other)).status, other).toBe(404);
    }
    expect(
      (await stripeAppReply(new Request(`https://foxhoundapp.com${PATH}`), env, PATH)).status,
    ).toBe(405);
  });
});

describe("reviewing and approving a dispute in Stripe", () => {
  async function seedDispute(linkedAs: string | null) {
    await seed();
    const db = harness.db as ReturnType<typeof createInMemoryDb>["db"];
    const at = new Date("2026-11-30T00:00:00.000Z");
    await db.insert(user).values({ id: "u_1", name: "D", email: "d@example.com" });
    await db.insert(schema.accountMembers).values({
      id: "m_1",
      accountId: "acc_1",
      userId: "u_1",
      role: "owner",
      status: "active",
      createdAt: at,
    });
    if (linkedAs) {
      await db.insert(schema.stripeAppUsers).values({
        id: "sau_1",
        accountId: "acc_1",
        stripeUserId: linkedAs,
        stripeAccountId: "acct_m",
        livemode: true,
        userId: "u_1",
        createdAt: at,
      });
    }
    await db.insert(schema.disputes).values({
      id: "d_1",
      accountId: "acc_1",
      stripeDisputeId: "dp_1",
      stripeChargeId: "ch_1",
      amountCents: 9_900,
      currency: "usd",
      reason: "fraudulent",
      status: "needs_response",
      state: "pending_review",
      createdAt: at,
    });
    const evidence = (id: string, fieldName: string, fieldValue: string) => ({
      id,
      disputeId: "d_1",
      accountId: "acc_1",
      fieldName,
      fieldValue,
      createdAt: at,
    });
    await db
      .insert(schema.disputeEvidence)
      .values([
        evidence("e_1", "uncategorized_text", "The customer received the order."),
        evidence("e_2", "shipping_tracking_number", "1Z999"),
        evidence("e_3", "file_upload", "evidence/acc_1/d_1/receipt.pdf"),
        evidence("e_4", "customer_name", " "),
      ]);
  }

  it("shows the saved evidence as it will be submitted, and that the linked owner may approve it", async () => {
    await seedDispute("usr_1");
    const res = await ask("dispute", { dispute_id: "d_1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      dispute: {
        id: "d_1",
        stateLabel: "Pending review",
        path: "/open?account=acc_1&to=%2Fdisputes%2Fd_1",
      },
      narrative: "The customer received the order.",
      fields: [{ label: "Tracking number", value: "1Z999" }],
      files: ["receipt.pdf"],
      approvable: true,
      canApprove: true,
    });
  });

  it("approves as the owner the Stripe user linked as, then shows the dispute again", async () => {
    await seedDispute("usr_1");
    const res = await ask("approve", { dispute_id: "d_1" });
    expect(res.status).toBe(200);
    expect(harness.approvals).toEqual([
      { accountId: "acc_1", disputeId: "d_1", approver: { userId: "u_1", email: "d@example.com" } },
    ]);
    harness.approval = { ok: false, error: "Stripe did not accept the submission: x", status: 400 };
    const refused = await ask("approve", { dispute_id: "d_1" });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: "approve_failed",
      reason: "Stripe did not accept the submission: x",
    });
  });

  it("passes on which evidence the owner was shown", async () => {
    await seedDispute("usr_1");
    const { evidenceHash } = (await (await ask("dispute", { dispute_id: "d_1" })).json()) as {
      evidenceHash: string;
    };
    expect(evidenceHash).toMatch(/^[0-9a-f]{64}$/);
    await ask("approve", { dispute_id: "d_1", evidence_hash: evidenceHash });
    expect(harness.shown).toBe(evidenceHash);
  });

  it("lets a Stripe user Foxhound does not know as the owner read the dispute but never approve it", async () => {
    await seedDispute("usr_1");
    const other = { ...caller, userId: "usr_2" };
    expect(await (await ask("dispute", { dispute_id: "d_1" }, other)).json()).toMatchObject({
      approvable: true,
      canApprove: false,
    });
    const res = await ask("approve", { dispute_id: "d_1" }, other);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "not_owner" });
    expect(harness.approvals).toEqual([]);
  });

  it("lets an owner linked in one trip approve, once they confirm which Stripe user they are", async () => {
    await seedDispute(null);
    expect((await ask("approve", { dispute_id: "d_1" })).status).toBe(403);
    const install = { stripeAccountId: "acct_m", livemode: true };
    const verifier = "v".repeat(43);
    const at = new Date();
    await (harness.db as ReturnType<typeof createInMemoryDb>["db"]).insert(session).values({
      id: "s_1",
      userId: "u_1",
      token: "t_1",
      expiresAt: new Date(at.getTime() + 3_600_000),
      createdAt: at,
      updatedAt: at,
    });
    expect(await requestOwnerClaim(env, install, { userId: "u_1", sessionId: "s_1" })).toBe(true);
    const code = await issueClaimCode(env, install, "u_1", base64url(await sha256(verifier)));
    const confirmed = await ask("confirm", { code: code!, verifier });
    expect(await confirmed.json()).toMatchObject({ linked: true, accountId: "acc_1" });
    // Its history was read when it was linked.
    expect(harness.backfills).not.toContainEqual({ stripeUserId: "acct_m", livemode: true });
    expect((await ask("approve", { dispute_id: "d_1" })).status).toBe(200);
  });

  it("refuses a malformed id, another account's dispute, and an unlinked account", async () => {
    await seedDispute("usr_1");
    // A dispute that exists, on a different Foxhound account, so a lookup that dropped the account filter would find it.
    const db = harness.db as ReturnType<typeof createInMemoryDb>["db"];
    const at = new Date("2026-11-30T00:00:00.000Z");
    await db.insert(schema.accounts).values({ id: "acc_2", name: "Other", createdAt: at });
    await db.insert(schema.disputes).values({
      id: "d_other",
      accountId: "acc_2",
      stripeDisputeId: "dp_other",
      stripeChargeId: "ch_other",
      amountCents: 5_000,
      currency: "usd",
      reason: "fraudulent",
      status: "needs_response",
      state: "pending_review",
      createdAt: at,
    });
    expect((await ask("dispute", { dispute_id: "../x" })).status).toBe(400);
    expect((await ask("approve", {})).status).toBe(400);
    expect((await ask("dispute", { dispute_id: "d_other" })).status).toBe(404);
    expect((await ask("approve", { dispute_id: "d_other" })).status).toBe(404);
    const unlinked = { ...caller, livemode: false };
    const res = await stripeAppReply(
      post(
        { ...body, livemode: false, dispute_id: "d_1" },
        await signed(unlinked, SECRET, "dispute", "d_1"),
        "/api/stripe-app/dispute",
      ),
      env,
      "/api/stripe-app/dispute",
    );
    expect(res.status).toBe(409);
    expect(harness.approvals).toEqual([]);
  });
});

describe("two Stripe connections on one Foxhound account", () => {
  const other = { userId: "usr_1", stripeAccountId: "acct_b", livemode: true };
  const asOther = (path: string, extra: object) =>
    ask(path, { ...extra, account_id: "acct_b" }, other);

  async function seedTwo() {
    await seed();
    const db = harness.db as ReturnType<typeof createInMemoryDb>["db"];
    const at = new Date();
    await db.insert(schema.stripeConnections).values({
      id: "conn_2",
      accountId: "acc_1",
      stripeUserId: "acct_b",
      createdAt: at,
    });
    await db.insert(user).values({ id: "u_1", name: "D", email: "d@example.com" });
    await db.insert(schema.accountMembers).values({
      id: "m_1",
      accountId: "acc_1",
      userId: "u_1",
      role: "owner",
      status: "active",
      createdAt: at,
    });
    // The same person owns the account and confirmed both installs, so only the connection tells the rows apart.
    await db.insert(schema.stripeAppUsers).values(
      ["acct_m", "acct_b"].map((stripeAccountId) => ({
        id: `sau_${stripeAccountId}`,
        accountId: "acc_1",
        stripeUserId: "usr_1",
        stripeAccountId,
        livemode: true,
        userId: "u_1",
        createdAt: at,
      })),
    );
    const payment = (id: string, stripeConnectionId: string | null, amountCents: number) => ({
      id,
      accountId: "acc_1",
      stripeConnectionId,
      stripeEventId: `evt_${id}`,
      stripeInvoiceId: `in_${id}`,
      stripeCustomerId: "cus_shared",
      customerEmail: "c@example.com",
      amountCents,
      currency: "usd",
      declineCategory: "soft",
      status: id === "fp_2_paid" ? "recovered" : "active",
      detectedAt: at,
      isRenewalNoise: false,
    });
    await db
      .insert(schema.failedPayments)
      .values([
        payment("fp_1", "conn_1", 4_200),
        payment("fp_2", "conn_2", 9_900),
        payment("fp_2_paid", "conn_2", 700),
        payment("fp_none", null, 100),
      ]);
    await db.insert(schema.recoveredPayments).values({
      id: "rp_2",
      accountId: "acc_1",
      failedPaymentId: "fp_2_paid",
      recoveredAt: at,
      amountCents: 700,
      currency: "usd",
      recoveryMethod: "retry",
      attributionKind: "foxhound_retry",
    });
    const dispute = (id: string, stripeConnectionId: string | null) => ({
      id,
      accountId: "acc_1",
      stripeConnectionId,
      stripeDisputeId: `dp_${id}`,
      stripeChargeId: `ch_${id}`,
      stripePaymentIntentId: "pi_shared",
      stripeCustomerId: "cus_shared",
      amountCents: 9_900,
      currency: "usd",
      reason: "fraudulent",
      status: "needs_response",
      state: "pending_review",
      evidenceDeadline: new Date(at.getTime() + 60 * 60_000),
      createdAt: at,
    });
    await db
      .insert(schema.disputes)
      .values([dispute("d_1", "conn_1"), dispute("d_2", "conn_2"), dispute("d_none", null)]);
  }

  it("counts only the caller's own connection in the summary", async () => {
    await seedTwo();
    expect(await (await ask("summary", {})).json()).toMatchObject({
      recoveredThisMonth: [],
      recoveryRatePct: 0,
      atRisk: [{ currency: "usd", cents: 4_200 }],
      activeSequenceCount: 1,
      openDisputeCount: 1,
      disputesDueSoonCount: 1,
    });
    expect(await (await asOther("summary", {})).json()).toMatchObject({
      recoveredThisMonth: [{ currency: "usd", cents: 700 }],
      recoveryRatePct: 50,
      atRisk: [{ currency: "usd", cents: 9_900 }],
      activeSequenceCount: 1,
      openDisputeCount: 1,
      disputesDueSoonCount: 1,
    });
  });

  it("opens no panel on the other connection's rows, or on a row with no connection on record", async () => {
    await seedTwo();
    const recovery = async (id: string) =>
      ((await (await ask("invoice", { object_id: id })).json()) as { recovery: unknown }).recovery;
    expect(await recovery("in_fp_1")).toMatchObject({ id: "fp_1" });
    expect(await recovery("in_fp_2")).toBeNull();
    expect(await recovery("in_fp_none")).toBeNull();

    const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
    const customer = (await (await ask("customer", { object_id: "cus_shared" })).json()) as {
      recoveries: { id: string }[];
      disputes: { id: string }[];
    };
    expect(ids(customer.recoveries)).toEqual(["fp_1"]);
    expect(ids(customer.disputes)).toEqual(["d_1"]);
    const theirs = (await (await asOther("customer", { object_id: "cus_shared" })).json()) as {
      recoveries: { id: string }[];
    };
    expect(ids(theirs.recoveries).sort()).toEqual(["fp_2", "fp_2_paid"]);
    const payment = (await (await ask("payment", { object_id: "pi_shared" })).json()) as {
      disputes: { id: string }[];
    };
    expect(ids(payment.disputes)).toEqual(["d_1"]);
  });

  it("reads and approves only the caller's own connection's disputes", async () => {
    await seedTwo();
    for (const id of ["d_2", "d_none"]) {
      expect((await ask("dispute", { dispute_id: id })).status).toBe(404);
      expect((await ask("approve", { dispute_id: id })).status).toBe(404);
    }
    expect(harness.approvals).toEqual([]);
    expect((await ask("approve", { dispute_id: "d_1" })).status).toBe(200);
    expect((await asOther("approve", { dispute_id: "d_2" })).status).toBe(200);
    expect(harness.approvals.map((a) => a.disputeId)).toEqual(["d_1", "d_2"]);
  });
});

describe("the gateway", () => {
  // The Dashboard extension's iframe has a null origin, so the browser marks every call it makes cross-site.
  const crossSite = (path: string, signature = "") =>
    new Request(`https://foxhoundapp.com${path}`, {
      method: "POST",
      headers: {
        Origin: "null",
        "Sec-Fetch-Site": "cross-site",
        "Content-Type": "application/json",
        "Stripe-Signature": signature,
      },
      body: JSON.stringify(body),
    });

  it("would refuse the extension's calls without the worker's exemption for the app's prefix", () => {
    // site-runtime's default block refuses them; workers/app.ts names the prefix in crossSiteExempt.
    expect(refuseCrossSite(crossSite(PATH))?.status).toBe(403);
    const worker = readFileSync(new URL("../workers/app.ts", import.meta.url), "utf8");
    expect(worker).toContain('crossSiteExempt: ["/api/auth/", "/api/stripe-app/"]');
  });

  it("takes a signature only for the route and the object it was made for", async () => {
    await seed();
    const url = (route: string) => `/api/stripe-app/${route}`;
    const send = async (route: string, extra: object, signature: string) =>
      (await stripeAppReply(post({ ...body, ...extra }, signature, url(route)), env, url(route)))
        .status;
    const forDispute = await signed(caller, SECRET, "dispute", "d_1");
    // Accepted, and then no such dispute.
    expect(await send("dispute", { dispute_id: "d_1" }, forDispute)).toBe(404);
    // Reading a dispute does not sign its approval, or another dispute's read.
    expect(await send("approve", { dispute_id: "d_1" }, forDispute)).toBe(401);
    expect(await send("dispute", { dispute_id: "d_other" }, forDispute)).toBe(401);
    const forInvoice = await signed(caller, SECRET, "invoice", "in_1");
    expect(await send("invoice", { object_id: "in_2" }, forInvoice)).toBe(401);
    expect(await send("summary", {}, forInvoice)).toBe(401);
    // An object that is not text is signed as none.
    expect(await send("invoice", { object_id: 7 }, await signed(caller, SECRET, "invoice"))).toBe(
      400,
    );
    expect(harness.approvals).toEqual([]);
  });

  it("answers no unsigned cross-site call on any route under the exempt prefix", async () => {
    await seed();
    const routes = [
      "status",
      "confirm",
      "summary",
      "invoice",
      "customer",
      "payment",
      "dispute",
      "approve",
    ];
    for (const route of routes) {
      const path = `/api/stripe-app/${route}`;
      expect((await stripeAppReply(crossSite(path), env, path)).status).toBe(401);
      const other = await signed(caller, "absec_other");
      expect((await stripeAppReply(crossSite(path, other), env, path)).status).toBe(401);
    }
    expect(harness.approvals).toEqual([]);
  });
});
