import { formatCount } from "@drdustinedwards/site-helpers/text";
import { formatMoney, formatMoneyShort } from "@dustinedwards/site-runtime/money";
import { monthKey } from "@dustinedwards/site-runtime/time";

import { DEMO_ACCOUNT_ID } from "~/lib/demo/constants";
import { planTierPill } from "~/lib/intelligence/customer-directory";
import {
  dayOverDayCents,
  monthLabel,
  newMrrMonthToDateCents,
  planBreakdownRows,
  signedMoney,
} from "~/lib/intelligence/dashboard";
import { listCustomerDirectory } from "~/lib/intelligence/directory.server";
import { healthScoreBand } from "~/lib/intelligence/health-band";
import { getChurnView, getMrrSnapshotSeries } from "~/lib/intelligence/trends.server";
import { getReportsArchive } from "~/lib/intelligence/views.server";

import { demoDb } from "./demo-db.server";
import type { IntelligencePreview, PreviewCustomerRow } from "./intelligence-preview";

// The data behind the /product/intelligence previews: the demo account's own rows, read by the functions the demo's Intelligence
// pages read them with: Dashboard from getMrrSnapshotSeries (as the StatCards write it), planBreakdownRows and the newest report
// (getReportsArchive); Customers from listCustomerDirectory's default order (health ascending) with planTierPill; Bands from
// getChurnView. One source, so the page and the demo show the same figures. Strings are formatted here, on the server, so server
// and browser render the same text. The route stores this page for five minutes, as /product/recovery.

const PREVIEW_CUSTOMER_ROWS = 5;

export async function getIntelligencePreview(
  env: Env,
  nowMs: number,
): Promise<IntelligencePreview> {
  const db = await demoDb(env);
  const [series, [report], directory, churn] = await Promise.all([
    getMrrSnapshotSeries(db, DEMO_ACCOUNT_ID, nowMs),
    getReportsArchive(db, DEMO_ACCOUNT_ID),
    listCustomerDirectory(db, DEMO_ACCOUNT_ID, {
      search: null,
      tier: null,
      healthBand: null,
      sort: "health_asc",
      page: 1,
    }),
    getChurnView(db, DEMO_ACCOUNT_ID, nowMs),
  ]);
  const latest = series[series.length - 1];
  const currency = latest?.currency ?? churn.currency;
  // A flat day reads +$0: the dashboard's "--" would look like a figure that failed to load.
  const delta = dayOverDayCents(series) ?? 0;

  // The lowest-scored customers who pay today: a canceled customer's MRR cell is a dash on the Customers page, which in a
  // five-row sample reads as a missing figure.
  const customers = directory.customers
    .filter(
      (c): c is typeof c & { healthScore: number } =>
        c.healthScore !== null && c.mrrContributionCents > 0,
    )
    .slice(0, PREVIEW_CUSTOMER_ROWS)
    .map((c): PreviewCustomerRow => {
      const pill = planTierPill(c.currentPlanTier);
      return {
        id: c.stripeCustomerId,
        name: c.customerName ?? "(unnamed)",
        planLabel: pill.label,
        planTone: pill.tone ?? null,
        healthScore: c.healthScore,
        band: healthScoreBand(c.healthScore),
        mrr: formatMoney(c.mrrContributionCents, c.currency),
      };
    });

  return {
    dashboard: {
      mrr: formatMoneyShort(latest?.totalMrrCents ?? 0, currency),
      activeCustomers: formatCount(latest?.activeCustomersCount ?? 0),
      dayOverDay: signedMoney(delta, currency),
      dayOverDaySign: Math.sign(delta) as -1 | 0 | 1,
      newMrrMtd: formatMoneyShort(newMrrMonthToDateCents(series, nowMs), currency),
      currency,
      // The preview draws the eight largest plans; the dashboard draws them all.
      plans: planBreakdownRows(latest?.perPlanBreakdown ?? null).slice(0, 8),
      narrative: report
        ? { month: monthLabel(monthKey(report.reportMonth)), text: report.narrative }
        : null,
    },
    customers,
    bands: churn.bands.map((b) => ({
      band: b.band,
      customerCount: b.customerCount,
      mrr: formatMoneyShort(b.mrrCents, churn.currency),
    })),
  };
}
