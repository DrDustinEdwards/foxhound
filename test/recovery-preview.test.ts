import { describe, expect, it } from "vitest";
import { isBillableRecoveryRow } from "~/lib/billing/billable-predicates";
import { DAY_MS, RECOVERY_MATURITY_MS } from "~/lib/constants";
import { DEMO_ACCOUNT_ID } from "~/lib/demo/constants";
import { buildTeamflowBase } from "~/lib/demo/customer-roster";
import { buildRecoverySeed } from "~/lib/demo/recovery-seed";
import { startOfUtcMonthMs } from "~/lib/billing/preview.server";

// The demo is seeded again every day, and the product page prints both totals one above the other.
describe("the demo's recovered totals", () => {
  it("are larger for all time than for this month, on every day of a year", () => {
    const start = Date.UTC(2027, 0, 1, 9);
    for (let day = 0; day < 365; day++) {
      const now = new Date(start + day * DAY_MS);
      const { recoveredPayments } = buildRecoverySeed(DEMO_ACCOUNT_ID, buildTeamflowBase(now), now);
      const total = (rows: typeof recoveredPayments) => rows.reduce((n, r) => n + r.amountCents, 0);
      const allTime = total(
        recoveredPayments.filter((r) => isBillableRecoveryRow(r, now.getTime())),
      );
      const thisMonth = total(
        recoveredPayments.filter(
          (r) =>
            r.recoveredAt.getTime() >= startOfUtcMonthMs(now.getTime()) &&
            isBillableRecoveryRow(r, r.recoveredAt.getTime() + RECOVERY_MATURITY_MS),
        ),
      );
      expect(allTime, now.toISOString()).toBeGreaterThan(thisMonth);
    }
  });
});
