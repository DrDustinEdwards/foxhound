import { and, eq, isNotNull } from "drizzle-orm";

import { customerContext, type Db } from "~/db";
import { getMrrAnalytics } from "~/lib/dashboard/stats.server";
import { HOUR_MS, INTELLIGENCE_REPORT_HOURLY_LIMIT } from "~/lib/constants";
import { isWithinRateLimit } from "~/lib/http/rate-limit";

import { writeNarrativeReport } from "./ai-run.server";
import { accountMoneyCurrency } from "./directory.server";
import type { GenerateReportError } from "./dashboard";
import { monthKey } from "@dustinedwards/site-runtime/time";
import { narrativeFactsFor, writeIntelligenceNarrative, type NarrativeCustomer } from "./narrative";
import { customerCurrency } from "./recommendations.server";
import type { HealthFactor } from "./risk";

// The dashboard's "Generate report" button: the nightly run's facts and writer (ai-run.server.ts) over the stored
// scores. Only the current month (the facts are today's). The rate limit fails open: the report costs nothing.

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const RATE_LIMIT_BUCKET = "intelligence-report";

export type GenerateReportResult =
  | { ok: true; month: string; narrative: string }
  | { ok: false; error: GenerateReportError };

export async function generateMonthlyReport(
  env: Env,
  db: Db,
  accountId: string,
  month: string,
  nowMs: number,
): Promise<GenerateReportResult> {
  if (!MONTH_PATTERN.test(month)) return { ok: false, error: "invalid_month" };
  const now = new Date(nowMs);
  if (month !== monthKey(now)) return { ok: false, error: "not_current_month" };

  if (
    !(await isWithinRateLimit(
      env,
      RATE_LIMIT_BUCKET,
      accountId,
      INTELLIGENCE_REPORT_HOURLY_LIMIT,
      HOUR_MS,
    ))
  ) {
    return { ok: false, error: "rate_limited" };
  }

  const [currency, rows, mrr] = await Promise.all([
    accountMoneyCurrency(db, accountId),
    db
      .select({
        id: customerContext.id,
        stripeCustomerId: customerContext.stripeCustomerId,
        customerName: customerContext.customerName,
        mrrContributionCents: customerContext.mrrContributionCents,
        currency: customerCurrency,
        healthScore: customerContext.healthScore,
        healthFactors: customerContext.healthFactors,
      })
      .from(customerContext)
      .where(and(eq(customerContext.accountId, accountId), isNotNull(customerContext.healthScore))),
    getMrrAnalytics(db, accountId),
  ]);

  const scored: NarrativeCustomer[] = rows.map((r) => ({
    customerContextId: r.id,
    stripeCustomerId: r.stripeCustomerId,
    customerName: r.customerName,
    mrrContributionCents: r.mrrContributionCents ?? 0,
    currency: r.currency,
    score: r.healthScore ?? 0,
    factors: (r.healthFactors as HealthFactor[] | null) ?? [],
  }));
  const facts = narrativeFactsFor({
    currency,
    mrrIncomplete: mrr.incomplete,
    otherCurrencySubscriptions: mrr.otherCurrencySubscriptions,
    mrrLatest: mrr.latest,
    scored,
  });

  const result = writeIntelligenceNarrative(facts);
  await writeNarrativeReport(db, { accountId, now, result, scored });
  return { ok: true, month, narrative: result.narrative };
}
