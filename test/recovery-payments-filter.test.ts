import { describe, expect, it } from "vitest";

import { DEMO_ACCOUNT_ID } from "~/lib/demo/constants";
import { seedDemoAccount } from "~/lib/demo/seed";
import {
  getGlobalPaymentStatusCounts,
  listFilteredFailedPayments,
  listPaymentSummaryRows,
  type FailedPaymentFilters,
} from "~/lib/recovery/queries.server";

import { createInMemoryDb } from "./helpers/inmemory-db";

// /recovery/payments filter, sort and summary counts run in SQL, against the seeded demo account.

const now = new Date("2026-07-21T00:00:00.000Z");

async function seededDb() {
  const { db } = createInMemoryDb();
  await seedDemoAccount(db, now);
  return db;
}

const BASE_FILTERS: FailedPaymentFilters = {
  search: null,
  status: null,
  declineCategory: null,
  detectedAfterMs: null,
  amountMinCents: null,
  amountMaxCents: null,
  sort: "newest",
  page: 1,
  pageSize: 50,
};

describe("listFilteredFailedPayments against the seeded demo account", () => {
  it("finds Kestrel Print Co's scripted failures by name search", async () => {
    const db = await seededDb();
    const result = await listFilteredFailedPayments(db, DEMO_ACCOUNT_ID, {
      ...BASE_FILTERS,
      search: "Kestrel",
    });
    expect(result.totalCount).toBe(3);
    expect(result.payments.every((p) => p.customerName === "Kestrel Print Co")).toBe(true);
  });

  it("sorts by amount ascending and descending", async () => {
    const db = await seededDb();
    const desc = await listFilteredFailedPayments(db, DEMO_ACCOUNT_ID, {
      ...BASE_FILTERS,
      sort: "amount_desc",
    });
    const amounts = desc.payments.map((p) => p.amountCents);
    expect(amounts).toEqual([...amounts].sort((a, b) => b - a));

    const asc = await listFilteredFailedPayments(db, DEMO_ACCOUNT_ID, {
      ...BASE_FILTERS,
      sort: "amount_asc",
    });
    const ascAmounts = asc.payments.map((p) => p.amountCents);
    expect(ascAmounts).toEqual([...ascAmounts].sort((a, b) => a - b));
  });

  it("an amount range only matches payments in its own currency", async () => {
    const db = await seededDb();
    const range = { ...BASE_FILTERS, amountMinCents: 10_000, amountMaxCents: 20_000 };
    const usd = await listFilteredFailedPayments(db, DEMO_ACCOUNT_ID, {
      ...range,
      amountCurrency: "usd",
    });
    const eur = await listFilteredFailedPayments(db, DEMO_ACCOUNT_ID, {
      ...range,
      amountCurrency: "eur",
    });
    expect(usd.totalCount).toBeGreaterThan(0);
    expect(eur.totalCount).toBe(0);
  });

  it("filters by a detected-after cutoff", async () => {
    const db = await seededDb();
    const cutoffMs = now.getTime() - 7 * 24 * 60 * 60 * 1000;
    const result = await listFilteredFailedPayments(db, DEMO_ACCOUNT_ID, {
      ...BASE_FILTERS,
      detectedAfterMs: cutoffMs,
    });
    expect(result.totalCount).toBeGreaterThan(0);
    for (const p of result.payments) {
      expect(p.detectedAt.getTime()).toBeGreaterThanOrEqual(cutoffMs);
    }
  });
});

async function listAll(db: Awaited<ReturnType<typeof seededDb>>) {
  const { payments } = await listFilteredFailedPayments(db, DEMO_ACCOUNT_ID, {
    ...BASE_FILTERS,
    sort: "newest",
    page: 1,
    pageSize: "all",
  });
  return payments;
}

describe("getGlobalPaymentStatusCounts", () => {
  it("matches a manual tally of every non-noise failed payment, ignoring all filters", async () => {
    const db = await seededDb();
    const all = await listAll(db);
    const counts = await getGlobalPaymentStatusCounts(db, DEMO_ACCOUNT_ID);
    expect(counts.all).toBe(all.length);
    expect(counts.active).toBe(all.filter((p) => p.status === "active").length);
    expect(counts.recovered).toBe(all.filter((p) => p.status === "recovered").length);
    expect(counts.failedUnrecovered).toBe(
      all.filter((p) => p.status === "failed_unrecovered").length,
    );
  });
});

describe("listPaymentSummaryRows", () => {
  it("respects declineCategory, so pill counts reflect the OTHER active filters", async () => {
    const db = await seededDb();
    const rows = await listPaymentSummaryRows(db, DEMO_ACCOUNT_ID, {
      ...BASE_FILTERS,
      declineCategory: "expired",
    });
    const all = await listAll(db);
    const manualCount = all.filter((p) => p.declineCategory === "expired").length;
    expect(rows).toHaveLength(manualCount);
  });
});
