import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

import { accounts, disputeEvidence, disputes } from "~/db";
import { RETENTION_DISPUTE_FILES_DAYS } from "~/lib/constants";
import { DISPUTE_DETAILS_ERASED } from "~/lib/disputes/labels";
import {
  clearClosedDisputeDetails,
  deleteAccountEvidenceFiles,
  sweepClosedDisputeFiles,
  type EvidenceRetentionBucket,
} from "~/lib/disputes/evidence-retention.server";

import { createInMemoryDb } from "./helpers/inmemory-db";

const NOW = new Date("2026-12-03T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function fakeBucket(keys: string[]) {
  const stored = new Set(keys);
  const bucket: EvidenceRetentionBucket = {
    delete: async (k: string | string[]) => {
      for (const key of Array.isArray(k) ? k : [k]) stored.delete(key);
    },
    list: (async (opts?: R2ListOptions) => {
      const all = [...stored].filter((k) => k.startsWith(opts?.prefix ?? "")).sort();
      const start = opts?.cursor ? Number(opts.cursor) : 0;
      const limit = opts?.limit ?? 1000;
      const page = all.slice(start, start + limit);
      const truncated = start + limit < all.length;
      return {
        objects: page.map((key) => ({ key })),
        truncated,
        cursor: truncated ? String(start + limit) : undefined,
        delimitedPrefixes: [],
      };
    }) as unknown as R2Bucket["list"],
  };
  return { bucket, stored };
}

async function seeded() {
  const { db } = createInMemoryDb();
  await db.insert(accounts).values([
    { id: "acc_1", name: "Acme", createdAt: NOW },
    { id: "acc_2", name: "Other", createdAt: NOW },
  ]);
  const dispute = (
    id: string,
    state: string,
    resolvedDaysAgo: number | null,
    accountId = "acc_1",
  ) => ({
    id,
    accountId,
    stripeDisputeId: `dp_${id}`,
    stripeChargeId: `ch_${id}`,
    amountCents: 5_000,
    currency: "usd",
    reason: "fraudulent",
    status: "lost",
    state,
    createdAt: new Date(NOW.getTime() - 200 * DAY),
    resolvedAt: resolvedDaysAgo === null ? null : new Date(NOW.getTime() - resolvedDaysAgo * DAY),
  });
  await db
    .insert(disputes)
    .values([
      dispute("old_lost", "resolved_lost", RETENTION_DISPUTE_FILES_DAYS + 1),
      dispute("recent_won", "resolved_won", RETENTION_DISPUTE_FILES_DAYS - 1),
      dispute("open", "submitted", null),
      dispute("reopened", "pending_review", RETENTION_DISPUTE_FILES_DAYS + 30),
    ]);
  const file = (disputeId: string, fieldName = "file_upload") => ({
    id: `ev_${disputeId}_${fieldName}`,
    disputeId,
    accountId: "acc_1",
    fieldName,
    fieldValue: fieldName === "file_upload" ? `acc_1/${disputeId}/receipt.pdf` : "Narrative.",
    createdAt: NOW,
  });
  await db
    .insert(disputeEvidence)
    .values([
      file("old_lost"),
      file("old_lost", "uncategorized_text"),
      file("recent_won"),
      file("open"),
      file("reopened"),
    ]);
  return db;
}

/** Every column the job blanks, filled, on rows seeded() made, one of them another account's. */
async function seededDetails() {
  const db = await seeded();
  const [row] = await db.select().from(disputes).where(eq(disputes.id, "old_lost"));
  const old = row!.resolvedAt;
  const like = (id: string, over: Partial<typeof disputes.$inferInsert>) => ({
    ...row!,
    id,
    stripeDisputeId: `dp_${id}`,
    ...over,
  });
  await db.insert(disputes).values([
    like("old_inquiry", { state: "inquiry_closed" }),
    like("old_won", { state: "resolved_won", accountId: "acc_2" }),
    like("on_the_day", {
      resolvedAt: new Date(NOW.getTime() - RETENTION_DISPUTE_FILES_DAYS * DAY),
    }),
    like("no_date", { resolvedAt: null }),
    like("submitted_old", { state: "submitted", resolvedAt: old }),
  ]);
  await db.update(disputes).set({
    stripeCustomerId: "cus_1",
    customerId: "cus_1",
    customerEmail: "jordan@example.com",
    customerName: "Jordan Lee",
    customerIp: "198.51.100.14",
    billingAddress: "1 Main St",
    avsResult: "pass",
    cvvResult: "pass",
    radarRiskScore: 12,
    radarRiskLevel: "normal",
    threeDSecure: "authenticated",
    priorChargesCount: 1,
    priorChargesTotal: 900,
    priorChargesJson: [{ amount: 900 }],
    subscriptionJson: { status: "active" },
    recoveryEmailsJson: [{ id: "e" }],
    structuredEvidenceJson: { a: "b" },
    aiResponseText: "Jordan paid.",
    triageReasoning: "Jordan has paid before.",
    triageRecommendation: "fight",
    outcome: "lost",
    outcomeAmountCents: 5_000,
    shippingTrackingNumber: "1Z",
    shippingCarrier: "UPS",
    shippingDate: NOW,
  });
  const text = (id: string, disputeId: string, accountId: string) => ({
    id,
    disputeId,
    accountId,
    fieldName: "customer_name",
    fieldValue: "Jordan Lee",
    createdAt: NOW,
  });
  await db.insert(disputeEvidence).values([
    text("ev_won", "old_won", "acc_2"),
    // A row under another account than its dispute's is never this dispute's to delete.
    text("ev_foreign", "old_lost", "acc_2"),
    text("ev_recent", "recent_won", "acc_1"),
    text("ev_no_date", "no_date", "acc_1"),
    text("ev_reopened", "reopened", "acc_1"),
  ]);
  const read = async () => ({
    disputes: new Map((await db.select().from(disputes)).map((d) => [d.id, d])),
    evidence: (await db.select().from(disputeEvidence)).sort((a, b) => (a.id < b.id ? -1 : 1)),
  });
  return { db, read };
}

const CLEARED = ["old_inquiry", "old_lost", "old_won"];

describe("closed dispute details", () => {
  it("blanks only disputes closed over 90 days ago, keeps every other column, and changes nothing twice", async () => {
    const { db, read } = await seededDetails();
    const before = await read();
    expect(await clearClosedDisputeDetails(db, NOW)).toBe(CLEARED.length);
    const after = await read();
    for (const [id, row] of before.disputes)
      expect(after.disputes.get(id), id).toEqual(
        CLEARED.includes(id) ? { ...row, ...DISPUTE_DETAILS_ERASED } : row,
      );
    // The uploaded file's row waits for the file job, which deletes the object first.
    const gone = ["ev_old_lost_uncategorized_text", "ev_won"];
    expect(after.evidence).toEqual(before.evidence.filter((e) => !gone.includes(e.id)));

    expect(await clearClosedDisputeDetails(db, NOW)).toBe(0);
    expect(await read()).toEqual(after);
  });

  it("goes on past a batch that fails, then reports the run failed", async () => {
    const { db, read } = await seededDetails();
    const { disputes: rows } = await read();
    const many = Array.from({ length: 500 }, (_, i) => ({
      ...rows.get("old_lost")!,
      id: `a_${String(i).padStart(3, "0")}`,
      stripeDisputeId: `dp_a_${i}`,
    }));
    for (let i = 0; i < many.length; i += 100)
      await db.insert(disputes).values(many.slice(i, i + 100));
    vi.spyOn(db, "batch").mockRejectedValueOnce(new Error("d1 down"));
    await expect(clearClosedDisputeDetails(db, NOW)).rejects.toThrow(
      /3 dispute\(s\) cleared: d1 down/,
    );
    const after = await read();
    expect(after.disputes.get("a_000")!.customerName).toBe("Jordan Lee");
    expect(after.disputes.get("old_lost")!.customerName).toBeNull();
    expect(await clearClosedDisputeDetails(db, NOW)).toBe(500);
  });
});

describe("evidence file retention", () => {
  it("deletes only files of disputes closed more than the window ago, the object and its row", async () => {
    const db = await seeded();
    const { bucket, stored } = fakeBucket([
      "acc_1/old_lost/receipt.pdf",
      "acc_1/recent_won/receipt.pdf",
      "acc_1/open/receipt.pdf",
      "acc_1/reopened/receipt.pdf",
    ]);
    expect(await sweepClosedDisputeFiles(db, bucket, NOW)).toBe(1);
    expect([...stored].sort()).toEqual([
      "acc_1/open/receipt.pdf",
      "acc_1/recent_won/receipt.pdf",
      "acc_1/reopened/receipt.pdf",
    ]);
    const left = await db.select({ id: disputeEvidence.id }).from(disputeEvidence);
    expect(left.map((r) => r.id).sort()).toEqual([
      "ev_old_lost_uncategorized_text",
      "ev_open_file_upload",
      "ev_recent_won_file_upload",
      "ev_reopened_file_upload",
    ]);
    expect(await sweepClosedDisputeFiles(db, bucket, NOW)).toBe(0);
  });

  it("keeps the row when the object delete fails, so the next night tries again", async () => {
    const db = await seeded();
    const bucket: EvidenceRetentionBucket = {
      delete: async () => {
        throw new Error("r2 down");
      },
      list: fakeBucket([]).bucket.list,
    };
    await expect(sweepClosedDisputeFiles(db, bucket, NOW)).rejects.toThrow("r2 down");
    const rows = await db.select({ id: disputeEvidence.id }).from(disputeEvidence);
    expect(rows.map((r) => r.id)).toContain("ev_old_lost_file_upload");
  });

  it("removes every file under a deleted account's prefix, page by page, and no other account's", async () => {
    const keys = Array.from({ length: 1_203 }, (_, i) => `acc_1/d${i}/f.pdf`);
    const { bucket, stored } = fakeBucket([...keys, "acc_10/d/f.pdf", "acc_2/d/f.pdf"]);
    expect(await deleteAccountEvidenceFiles(bucket, "acc_1")).toBe(1_203);
    expect([...stored].sort()).toEqual(["acc_10/d/f.pdf", "acc_2/d/f.pdf"]);
  });

  it("throws when a bucket keeps listing files it was told to delete, so the cleanup stays owed", async () => {
    const stubborn: EvidenceRetentionBucket = {
      delete: async () => {},
      list: (async () => ({ objects: [{ key: "acc_1/d/f.pdf" }] })) as unknown as R2Bucket["list"],
    };
    await expect(deleteAccountEvidenceFiles(stubborn, "acc_1")).rejects.toThrow(/remain/);
  });
});
