import { beforeEach, describe, expect, it, vi } from "vitest";

import { failedPayments, recoverySteps } from "~/db/schema";

import { merchantContext } from "./helpers/merchant-context";
import { addAccount, addFailedPayment } from "./helpers/seed";
import { createInMemoryDb, runStatement } from "./helpers/inmemory-db";

const harness = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("~/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/db")>()),
  getDb: () => harness.db,
}));

const route = await import("~/routes/app/recovery/payments/index");
const exportRoute = await import("~/routes/app/recovery/payments/export");
const NOW = Date.parse("2026-10-16T12:00:00.000Z");
const DAY = 86_400_000;

type LoaderData = Awaited<ReturnType<typeof route.loader>>;

const A = "acct_alpha";

const contextFor = (accountId: string) => merchantContext({ accountId });

async function load(path: string): Promise<LoaderData> {
  return (await route.loader({
    context: contextFor(A),
    request: new Request(`https://foxhoundapp.test${path}`),
    params: {},
  } as never)) as LoaderData;
}

let seq = 0;
function seed(
  sqlite: ReturnType<typeof createInMemoryDb>["sqlite"],
  over: Partial<typeof failedPayments.$inferInsert>,
): string {
  const id = `fp_${++seq}`;
  addFailedPayment(sqlite, {
    id,
    accountId: A,
    customerName: "Jordan Lee",
    amountCents: 1000,
    declineCode: "insufficient_funds",
    detectedAt: new Date(NOW - DAY),
    ...over,
  });
  return id;
}

describe("recovery payments", () => {
  let sqlite: ReturnType<typeof createInMemoryDb>["sqlite"];
  let db: ReturnType<typeof createInMemoryDb>["db"];

  beforeEach(() => {
    ({ sqlite, db } = createInMemoryDb());
    harness.db = db;
    addAccount(sqlite, { id: A });
  });

  it("names the next step by Foxhound's schedule and counts done of total", async () => {
    const id = seed(sqlite, { declineCategory: "soft" });
    const steps = [
      {
        stepType: "retry_early",
        stepNumber: 1,
        executedAt: new Date(NOW - DAY),
        result: "retry_card_declined",
      },
      { stepType: "email_day1", stepNumber: 2, executedAt: null, result: null },
      { stepType: "retry_day2", stepNumber: 3, executedAt: null, result: null },
    ];
    steps.forEach((s, i) =>
      runStatement(
        sqlite,
        db.insert(recoverySteps).values({
          id: `st_${i}`,
          accountId: A,
          failedPaymentId: id,
          stepType: s.stepType,
          stepNumber: s.stepNumber,
          scheduledAt: new Date(NOW),
          executedAt: s.executedAt,
          result: s.result,
        } as typeof recoverySteps.$inferInsert),
      ),
    );
    const out = await load("/recovery/payments");
    expect(out.result.payments[0]!.steps).toEqual({ completed: 1, total: 3, next: "Day 1 email" });
  });

  it("counts a customer's other failures and flags a note, sending no raw note text", async () => {
    seed(sqlite, { stripeCustomerId: "cus_r", notes: "Called them" });
    seed(sqlite, { stripeCustomerId: "cus_r" });
    seed(sqlite, { stripeCustomerId: "cus_r" });
    const out = await load("/recovery/payments");
    const first = out.result.payments[0]!;
    expect(out.result.payments.map((p) => p.priorFailures)).toEqual([2, 2, 2]);
    expect(out.result.payments.some((p) => p.hasNote)).toBe(true);
    expect(JSON.stringify(first)).not.toContain("Called them");
    expect(first).not.toHaveProperty("stripeCustomerId");
  });

  async function exportRows(path: string): Promise<string[]> {
    const res = (await exportRoute.loader({
      context: contextFor(A),
      request: new Request(`https://foxhoundapp.test${path}`),
      params: {},
    } as never)) as Response;
    expect(res.status).toBe(200);
    return (await res.text()).trim().split("\r\n").slice(1);
  }

  it("exports the rows on screen, never every filtered row", async () => {
    for (let i = 0; i < 30; i++) seed(sqlite, { detectedAt: new Date(NOW - (i + 1) * 60_000) });
    expect(await exportRows("/recovery/payments/export.csv")).toHaveLength(25);
    expect(await exportRows("/recovery/payments/export.csv?perPage=10&page=3")).toHaveLength(10);
    expect(await exportRows("/recovery/payments/export.csv?page=2")).toHaveLength(5);
    expect(await exportRows("/recovery/payments/export.csv?perPage=all")).toHaveLength(30);
  });
});
