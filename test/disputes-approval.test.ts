import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vitest";

import * as schema from "~/db/schema";
import {
  approveAndSubmit,
  hashEvidence,
  type ApproveAndSubmitDeps,
  type PendingApprovalOutcome,
} from "~/lib/disputes/approval";
import { buildSubmissionConfirmationBatch } from "~/lib/disputes/approval.server";
import type { DisputeSubmissionResult, DisputeSubmitter } from "~/lib/disputes/submission";

const now = new Date("2026-07-18T00:00:00.000Z");
const db = drizzle({} as never, { schema });

function sqlOf(item: unknown): { sql: string; params: unknown[] } {
  return (item as { toSQL(): { sql: string; params: unknown[] } }).toSQL();
}

it("hashes the evidence the same in any field order, and differently when a value changes", async () => {
  const product = { fieldName: "product_description", fieldValue: "Widget" };
  const email = { fieldName: "customer_email_address", fieldValue: "a@b.com" };
  const hash = await hashEvidence([product, email]);
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  expect(await hashEvidence([email, product])).toBe(hash);
  expect(await hashEvidence([{ ...product, fieldValue: "Widget v2" }, email])).not.toBe(hash);
});

describe("buildSubmissionConfirmationBatch", () => {
  it("sets submitted_at once, keeping a resolved dispute's state", () => {
    const batch = buildSubmissionConfirmationBatch(db, {
      submittedBy: "owner@example.com",
      submittedAt: now,
      approval: {
        disputeId: "dsp_1",
        accountId: "acc_1",
        approvedByUserId: "user_1",
        approvedByEmail: "owner@example.com",
        evidenceVersionHash: "abc123",
        approvedAt: now,
        standingOptInAt: null,
      },
    });
    // The update, and the approval record again in case a refused twin released it.
    expect(batch.length).toBe(2);
    expect(sqlOf(batch[1]).sql).toMatch(/insert into .*dispute_approvals.*on conflict do nothing/i);
    const update = sqlOf(batch[0]);
    expect(update.sql).toMatch(/update .*disputes/i);
    expect(update.sql).toMatch(/submitted_at/i);
    expect(update.sql).toMatch(/"submitted_at" is null/i); // written once
    expect(update.sql).toMatch(/case when/i); // a resolved state is kept
    expect(update.params).toContain("submitted");
    expect(update.params).toContain("dsp_1");
  });
});

describe("approveAndSubmit", () => {
  function harness(
    over: Partial<{
      pending: PendingApprovalOutcome;
      submit: DisputeSubmissionResult;
      confirmThrows: boolean;
      submitter: DisputeSubmitter;
    }> = {},
  ) {
    const calls: string[] = [];
    const deps: ApproveAndSubmitDeps = {
      writePendingApproval: async () => {
        calls.push("pending");
        return over.pending ?? "created";
      },
      submitterAtStripe: async () => {
        calls.push("stripe_read");
        return over.submitter ?? null;
      },
      submit: async () => {
        calls.push("submit");
        return over.submit ?? { ok: true };
      },
      releaseApproval: async () => {
        calls.push("release");
      },
      confirmSubmission: async () => {
        calls.push("confirm");
        if (over.confirmThrows) throw new Error("D1_ERROR: database is locked");
      },
    };
    return { calls, deps };
  }

  it("a refused submission releases the approval and never writes the submitted marker", async () => {
    const { calls, deps } = harness({
      submit: { ok: false, error: "evidence too long", refused: true },
    });
    const result = await approveAndSubmit(deps);
    expect(result).toEqual({
      status: "error",
      message: "Nothing was submitted. evidence too long",
    });
    expect(calls).toEqual(["pending", "submit", "release"]);
  });

  it("an unconfirmed submission keeps the approval, so the next try reads Stripe first", async () => {
    const { calls, deps } = harness({ submit: { ok: false, error: "timeout", refused: false } });
    expect((await approveAndSubmit(deps)).status).toBe("error");
    expect(calls).toEqual(["pending", "submit"]);
  });

  it("a resumed approval Stripe already holds goes straight to confirm, never submitting twice", async () => {
    const { calls, deps } = harness({ pending: "resume", submitter: "foxhound" });
    expect((await approveAndSubmit(deps)).status).toBe("submitted");
    expect(calls).toEqual(["pending", "stripe_read", "confirm"]);
  });

  it("a resumed approval the merchant submitted in Stripe meanwhile is never marked as Foxhound's", async () => {
    const { calls, deps } = harness({ pending: "resume", submitter: "elsewhere" });
    expect((await approveAndSubmit(deps)).status).toBe("error");
    expect(calls).toEqual(["pending", "stripe_read"]);
  });

  it("a resumed approval Stripe does not hold yet is submitted again", async () => {
    const { calls, deps } = harness({ pending: "resume" });
    expect((await approveAndSubmit(deps)).status).toBe("submitted");
    expect(calls).toEqual(["pending", "stripe_read", "submit", "confirm"]);
  });

  it("an already-confirmed submission is rejected before any Stripe call", async () => {
    const { calls, deps } = harness({ pending: "already_submitted" });
    const result = await approveAndSubmit(deps);
    expect(result.status).toBe("error");
    // Neither submit nor confirm runs: no re-submission of an already-submitted dispute.
    expect(calls).toEqual(["pending"]);
  });
});
