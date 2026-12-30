import { DAY, NOW, OLD, OLDER, OWNER_EMAIL } from "./helpers/account-deletion-seed";
import {
  db,
  deleteUserAccountLocal,
  dumpAll,
  feePicture,
  foreignKeyViolations,
  seedBoth,
} from "./helpers/account-deletion";
import { ENCRYPTION } from "./helpers/integrations";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import * as schema from "~/db/schema";
import { user } from "~/db/auth-schema";
import { accountDeletionHooks } from "~/lib/auth/delete-account.server";
import { ownedAccountNames } from "~/lib/auth/deletion-copy";
import { retryPendingEvidenceCleanup } from "~/lib/disputes/evidence-retention.server";
import { listMemberships } from "~/lib/auth/account";
import { encryptToken } from "~/lib/stripe/encryption";

describe("account deletion: the fee survives", () => {
  it("the fee for the account computes to the same amount after deletion as before", async () => {
    const { me } = await seedBoth();
    const before = await feePicture(me.accountId);
    expect(before.estimatedInvoice).toEqual([{ currency: "usd", cents: 2_000 + 10_000 }]);

    const result = await deleteUserAccountLocal(db, me.userId, NOW);
    expect(result.status).toBe("deleted");

    expect(await feePicture(me.accountId)).toEqual(before);
    expect(foreignKeyViolations()).toEqual([]);
  });

  it("keeps the evidence chain action -> recovery -> line item, by id", async () => {
    const { me } = await seedBoth();
    await deleteUserAccountLocal(db, me.userId, NOW);

    const rp = await db
      .select()
      .from(schema.recoveredPayments)
      .where(eq(schema.recoveredPayments.accountId, me.accountId));
    expect(rp.map((r) => r.id).sort()).toEqual(["me-rp-billable", "me-rp-billed", "me-rp-free"]);
    const steps = await db
      .select()
      .from(schema.recoverySteps)
      .where(eq(schema.recoverySteps.accountId, me.accountId));
    expect(steps.map((s) => s.id).sort()).toEqual(["me-step-billable", "me-step-billed"]);
    // email_engaged stays provable only if the attributing click keeps its timing.
    const clicks = await db
      .select()
      .from(schema.engagementEvents)
      .where(eq(schema.engagementEvents.accountId, me.accountId));
    expect(clicks.map((c) => c.id)).toEqual(["me-click-billable"]);
    expect(clicks[0].occurredAt).toEqual(OLDER);
    const fps = await db
      .select()
      .from(schema.failedPayments)
      .where(eq(schema.failedPayments.accountId, me.accountId));
    expect(fps.map((f) => f.id).sort()).toEqual(["me-fp-billable", "me-fp-billed", "me-fp-free"]);
    const disputes = await db
      .select()
      .from(schema.disputes)
      .where(eq(schema.disputes.accountId, me.accountId));
    expect(disputes.map((d) => d.id)).toEqual(["me-d-won"]);
    expect(disputes[0]).toMatchObject({
      stripeDisputeId: "dp_me_d-won",
      amountCents: 50_000,
      resolvedFeeCents: 10_000,
    });
    const approvals = await db
      .select()
      .from(schema.disputeApprovals)
      .where(eq(schema.disputeApprovals.accountId, me.accountId));
    expect(approvals.map((a) => a.id)).toEqual(["me-d-won-approval"]);
    const lines = await db
      .select()
      .from(schema.billingLineItems)
      .where(eq(schema.billingLineItems.accountId, me.accountId));
    expect(lines.map((l) => l.recoveredPaymentId)).toEqual(["me-rp-billed"]);
    const acct = await db
      .select()
      .from(schema.accounts)
      .where(eq(schema.accounts.id, me.accountId));
    expect(acct).toHaveLength(1);
    expect(acct[0].platformStripeCustomerId).toBe("cus_platform_me");
    expect(acct[0].cancelledAt).toEqual(NOW);
    expect(acct[0].liveSendsEnabled).toBe(false);
  });
});

describe("account deletion: email suppressions", () => {
  it("keeps a bounced address cut loose from the account and an opt-out with it, and drops rows that suppress nothing", async () => {
    const { me } = await seedBoth();
    await db.insert(schema.emailSuppressions).values([
      {
        email: "opted-out@example.com",
        token: "tok_1",
        accountId: me.accountId,
        suppressedAt: NOW,
        reason: "unsubscribe",
      },
      {
        email: "bounced@example.com",
        token: "tok_3",
        accountId: me.accountId,
        suppressedAt: NOW,
        reason: "hard_bounce",
      },
      { email: "never@example.com", token: "tok_2", accountId: me.accountId, suppressedAt: null },
    ]);

    await deleteUserAccountLocal(db, me.userId, NOW);

    const rows = (await db.select().from(schema.emailSuppressions)).filter((r) =>
      ["opted-out@example.com", "bounced@example.com", "never@example.com"].includes(r.email),
    );
    const byEmail = Object.fromEntries(rows.map((r) => [r.email, r]));
    expect(Object.keys(byEmail).sort()).toEqual(["bounced@example.com", "opted-out@example.com"]);
    expect(byEmail["bounced@example.com"]).toMatchObject({ accountId: null, token: "" });
    expect(byEmail["opted-out@example.com"]).toMatchObject({
      accountId: me.accountId,
      token: "",
      reason: "unsubscribe",
      suppressedAt: NOW,
    });
  });
});

describe("account deletion: scope", () => {
  it("deletes the account's connector call log, however new, and nobody else's", async () => {
    const { me, other } = await seedBoth();
    await db.insert(schema.mcpCalls).values(
      [me, other].map(({ accountId }) => ({
        id: `call_${accountId}`,
        accountId,
        apiKeyId: "key_1",
        tool: "foxhound_find_customer",
        arguments: { email: "payer@example.com" },
        outcome: "ok",
        createdAt: new Date(),
      })),
    );
    await db.insert(schema.stripeAppUsers).values(
      [me, other].map(({ accountId, userId }) => ({
        id: `sau_${accountId}`,
        accountId,
        stripeUserId: `usr_${accountId}`,
        stripeAccountId: `acct_${accountId}`,
        livemode: false,
        userId,
        createdAt: NOW,
      })),
    );
    await deleteUserAccountLocal(db, me.userId, NOW);
    expect((await db.select().from(schema.mcpCalls)).map((r) => r.accountId)).toEqual([
      other.accountId,
    ]);
    expect((await db.select().from(schema.stripeAppUsers)).map((r) => r.accountId)).toEqual([
      other.accountId,
    ]);
  });

  it("a second deletion is a no-op and writes nothing", async () => {
    const { me } = await seedBoth();
    await deleteUserAccountLocal(db, me.userId, NOW);
    const after = dumpAll();
    const second = await deleteUserAccountLocal(db, me.userId, new Date(NOW.getTime() + DAY));
    expect(second.status).toBe("not_found");
    expect(dumpAll()).toEqual(after);
  });

  it("a member who owns nothing loses only their own membership and personal rows", async () => {
    const { other } = await seedBoth();
    await db.insert(user).values({
      id: "user_teammate",
      name: "Tess Teammate",
      email: "tess@globex.test",
      updatedAt: OLD,
    });
    await db.insert(schema.accountMembers).values({
      id: "ot-tess",
      accountId: other.accountId,
      userId: "user_teammate",
      role: "member",
      status: "active",
      createdAt: OLD,
    });
    await db.insert(schema.disputeApprovals).values({
      id: "ot-tess-approval",
      disputeId: "ot-d-open",
      accountId: other.accountId,
      approvedByUserId: "user_teammate",
      approvedByEmail: "tess@globex.test",
      evidenceVersionHash: "h",
      approvedAt: OLD,
    });
    const accountBefore = await db
      .select()
      .from(schema.accounts)
      .where(eq(schema.accounts.id, other.accountId));

    const result = await deleteUserAccountLocal(db, "user_teammate", NOW);
    expect(result).toEqual({ status: "deleted", accountIds: [], liveConnections: [], tools: [] });

    expect(await db.select().from(user).where(eq(user.id, "user_teammate"))).toEqual([]);
    expect(
      await db.select().from(schema.accountMembers).where(eq(schema.accountMembers.id, "ot-tess")),
    ).toEqual([]);
    expect(
      await db.select().from(schema.accountMembers).where(eq(schema.accountMembers.id, "ot-owner")),
    ).toHaveLength(1);
    expect(
      await db.select().from(schema.accounts).where(eq(schema.accounts.id, other.accountId)),
    ).toEqual(accountBefore);
    const approval = await db
      .select()
      .from(schema.disputeApprovals)
      .where(eq(schema.disputeApprovals.id, "ot-tess-approval"));
    expect(approval[0]).toMatchObject({
      approvedByEmail: null,
      approvedByUserId: null,
      evidenceVersionHash: "h",
    });
    expect(JSON.stringify(dumpAll())).not.toContain("tess@globex.test");
    expect(foreignKeyViolations()).toEqual([]);
  });
});

describe("account deletion: what the person is told and what an admin can retry", () => {
  it("a failed Stripe revoke after deletion leaves one admin_audit_log row with no personal data", async () => {
    const { me } = await seedBoth();
    const hooks = accountDeletionHooks({} as Env, {
      deauthorize: async (_env, stripeUserId) =>
        stripeUserId === "acct_me" ? { ok: false, error: "grant not found" } : { ok: true },
    });
    await hooks.beforeDelete({ id: me.userId });
    await db.delete(user).where(eq(user.id, me.userId));
    await hooks.afterDelete({ id: me.userId });

    const rows = await db
      .select()
      .from(schema.adminAuditLog)
      .where(eq(schema.adminAuditLog.action, "user_self_deleted_account_deauthorize_failed"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      targetUserId: me.userId,
      targetEmail: null,
      metadata: { connection_id: "me-conn", stripe_user_id: "acct_me", error: "grant not found" },
    });
    expect(JSON.stringify(rows[0])).not.toContain(OWNER_EMAIL);
  });

  it("owes the Stripe revoke from the deletion itself, so a crash before the call leaves it to the retry", async () => {
    const { me } = await seedBoth();
    const hooks = accountDeletionHooks({} as Env, { deauthorize: async () => ({ ok: true }) });
    const owed = async () =>
      (
        await db
          .select({ at: schema.stripeConnections.deauthorizeFailedAt })
          .from(schema.stripeConnections)
          .where(eq(schema.stripeConnections.id, "me-conn"))
      )[0].at;
    await hooks.beforeDelete({ id: me.userId });
    expect(await owed()).not.toBeNull();
    await db.delete(user).where(eq(user.id, me.userId));
    await hooks.afterDelete({ id: me.userId });
    expect(await owed()).toBeNull();
  });

  it("removes each owned account's evidence files once the user is gone, and a failed removal never undoes it", async () => {
    const { me } = await seedBoth();
    await db
      .update(schema.accounts)
      .set({
        disputeAutoSubmit: true,
        disputeAutoSubmitByUserId: me.userId,
        disputeAutoSubmitByEmail: OWNER_EMAIL,
        disputeAutoSubmitAt: OLD,
      })
      .where(eq(schema.accounts.id, me.accountId));
    const account = async () =>
      (await db.select().from(schema.accounts).where(eq(schema.accounts.id, me.accountId)))[0];
    const cleared: string[] = [];
    const hooks = accountDeletionHooks({} as Env, {
      deauthorize: async () => ({ ok: true }),
      deleteEvidenceFiles: async (_env, accountId) => {
        cleared.push(accountId);
        throw new Error("r2 down");
      },
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await hooks.beforeDelete({ id: me.userId });
      await db.delete(user).where(eq(user.id, me.userId));
      await expect(hooks.afterDelete({ id: me.userId })).resolves.toBeUndefined();
      expect(cleared).toEqual([me.accountId]);
      expect(spy).toHaveBeenCalled();
      // The standing auto-submit approval named the owner, and the files are still owed.
      expect(await account()).toMatchObject({
        disputeAutoSubmit: null,
        disputeAutoSubmitByUserId: null,
        disputeAutoSubmitByEmail: null,
        disputeAutoSubmitAt: null,
        evidenceCleanupPendingAt: expect.any(Date),
      });
      const failing = async () => Promise.reject(new Error("r2 still down"));
      expect(await retryPendingEvidenceCleanup({} as Env, failing)).toBe(1);
      // With no bucket bound nothing was removed, so the files stay owed.
      expect(await retryPendingEvidenceCleanup({} as Env)).toBe(1);
      expect(await retryPendingEvidenceCleanup({} as Env, async () => 0)).toBe(0);
      expect((await account()).evidenceCleanupPendingAt).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("removes Foxhound from the person's Slack once the user is gone", async () => {
    const { me } = await seedBoth();
    // Two channels of one workspace, which is left once.
    for (const channel of ["C1", "C2"])
      await db.insert(schema.integrations).values({
        accountId: me.accountId,
        kind: "slack",
        label: "#billing",
        externalId: `T1:${channel}`,
        sealedConfig: await encryptToken(ENCRYPTION, JSON.stringify({ token: "xoxb-1" })),
        createdAt: OLD,
      });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      asked.push(`${url} ${String(init.body)}`);
      return Response.json({ ok: true });
    });
    const hooks = accountDeletionHooks(ENCRYPTION, { deauthorize: async () => ({ ok: true }) });
    try {
      await hooks.beforeDelete({ id: me.userId });
      await db.delete(user).where(eq(user.id, me.userId));
      expect(asked).toEqual([]);
      await hooks.afterDelete({ id: me.userId });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(asked).toEqual([
      "https://slack.com/api/apps.uninstall token=xoxb-1&client_id=&client_secret=",
    ]);
  });

  it("the owned-account list names only accounts the person owns", async () => {
    const { me } = await seedBoth();
    await db.insert(schema.accounts).values({ id: "acct_beta", name: "Beta Co", createdAt: OLD });
    await db.insert(schema.accountMembers).values({
      id: "m_beta",
      accountId: "acct_beta",
      userId: me.userId,
      role: "owner",
      status: "active",
      createdAt: OLD,
    });
    // A membership in the other merchant's account is not owned, so it goes unnamed.
    await db.insert(schema.accountMembers).values({
      id: "m_joined",
      accountId: "acct_other",
      userId: me.userId,
      role: "member",
      status: "active",
      createdAt: OLD,
    });
    const names = ownedAccountNames(await listMemberships(db, me.userId));
    expect([...names].sort()).toEqual(["Acme Widgets LLC", "Beta Co"]);
  });
});
