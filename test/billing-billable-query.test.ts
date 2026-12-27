import { drizzle } from "drizzle-orm/d1";
import { expect, it } from "vitest";

import * as schema from "~/db/schema";
import { getBillableDisputes } from "~/db/billable";

// Asserts the emitted SQL: the dispute clauses no database-backed test reaches. The other exclusions are
// proven by the billing-invoice-batch, billing-preview and billing-guarded-insert tests.

const db = drizzle({} as never, { schema });

it("getBillableDisputes bills only disputes Foxhound submitted and that resolved by asOf", () => {
  const { sql } = getBillableDisputes(db, "acc_1", Date.UTC(2026, 6, 1)).toSQL();
  expect(sql).toMatch(/"?submitted_at"?\s+is\s+not\s+null/i);
  expect(sql).toMatch(/"?resolved_at"?\s*<=/i);
});
