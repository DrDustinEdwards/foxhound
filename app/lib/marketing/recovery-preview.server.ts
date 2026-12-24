import { getDb } from "~/db";
import {
  getPaymentStepSummaries,
  getRecoveryDashboardWindow,
  getRecoveryRoi,
} from "~/lib/dashboard/recovery-window.server";
import { DEMO_ACCOUNT_ID } from "~/lib/demo/constants";
import { ensureDemoSeeded } from "~/lib/demo/seed";

import type { RecoveryPreview } from "./recovery-preview";

// The data behind the /product/recovery previews: the demo account's own rows, read by the functions the demo's dashboard loader
// (routes/app/recovery/index.tsx) reads them with, at the 30-day range the dashboard opens on. One source, so the page and the demo
// show the same figures. The demo is reseeded daily and its figures move with the clock (30-day windows, the fee's 30-day wait), so
// the route stores this page for five minutes, not a day.

export async function getRecoveryPreview(env: Env, nowMs: number): Promise<RecoveryPreview> {
  await ensureDemoSeeded(env);
  const db = getDb(env);
  const w = await getRecoveryDashboardWindow(db, DEMO_ACCOUNT_ID, "30d", nowMs);
  const [roi, steps] = await Promise.all([
    getRecoveryRoi(db, DEMO_ACCOUNT_ID, nowMs),
    getPaymentStepSummaries(db, DEMO_ACCOUNT_ID, w.recentPayments),
  ]);
  return {
    nowMs,
    roi,
    steps,
    w: {
      rangeLabel: w.rangeLabel,
      currency: w.currency,
      recoveredRevenue: w.recoveredRevenue,
      atRiskRevenue: w.atRiskRevenue,
      recoveryRatePct: w.recoveryRatePct,
      connection: w.connection && { mrrEstimateCents: w.connection.mrrEstimateCents },
      totalFailedCount: w.totalFailedCount,
      activePaymentsCount: w.activePaymentsCount,
      previousFailureCounts: w.previousFailureCounts,
      recentPayments: w.recentPayments.map((p) => ({
        id: p.id,
        stripeCustomerId: p.stripeCustomerId,
        customerName: p.customerName,
        customerEmail: p.customerEmail,
        kind: p.kind,
        stripePaymentLinkId: p.stripePaymentLinkId,
        planName: p.planName,
        amountCents: p.amountCents,
        currency: p.currency,
        declineCategory: p.declineCategory,
        declineCode: p.declineCode,
        status: p.status,
        detectedAt: p.detectedAt,
      })),
    },
  };
}
