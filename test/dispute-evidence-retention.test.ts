import { describe, expect, it } from "vitest";

import { accounts, disputeEvidence, disputes } from "~/db";
import { RETENTION_DISPUTE_FILES_DAYS } from "~/lib/constants";
import {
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
