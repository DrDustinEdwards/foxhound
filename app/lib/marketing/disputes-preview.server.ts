import { formatDate } from "capsomer/behavior/time";
import { formatMoney } from "@dustinedwards/site-runtime/money";

import { DEMO_ACCOUNT_ID } from "~/lib/demo/constants";
import { getDisputeFeesOwed } from "~/lib/disputes/fees-owed.server";
import {
  daysUntilDeadline,
  deadlineUrgency,
  disputeListStatus,
  humanizeDisputeReason,
  isDisputeResolved,
} from "~/lib/disputes/labels";
import { evidenceFieldLabel, evidenceFieldText, splitEvidence } from "~/lib/disputes/detail";
import {
  disputeStatGroups,
  getDisputeDetail,
  getDisputesWithEvidence,
  listDisputesPage,
} from "~/lib/disputes/queries.server";
import { computeDisputeStatsFromGroups, winRateCard } from "~/lib/disputes/stats";
import { accountMoneyCurrency } from "~/lib/intelligence/directory.server";
import { formatAmounts, groupSumByCurrency } from "~/lib/money/totals";

import { demoDb } from "./demo-db.server";
import type { DisputesPreview, PreviewDisputeRow, PreviewEvidence } from "./disputes-preview";

// The data behind the /product/disputes previews: the demo account's own rows, read by the functions the demo's disputes page
// (routes/app/disputes/index.tsx) reads them with: the cards from disputeStatGroups and getDisputeFeesOwed, the newest disputes from
// listDisputesPage, status words from disputeListStatus with getDisputesWithEvidence. One source, so the page and the demo show the
// same figures. Strings are formatted here, on the server, so server and browser render the same text. Deadlines count days from
// now, so the route stores this page for five minutes, not a day.

/** The dispute table preview's rows; the dashboard preview draws the first four. */
const PREVIEW_ROWS = 6;

export async function getDisputesPreview(env: Env, nowMs: number): Promise<DisputesPreview> {
  const db = await demoDb(env);
  const [groups, feesOwed, currency, { rows: disputes }] = await Promise.all([
    disputeStatGroups(db, DEMO_ACCOUNT_ID),
    getDisputeFeesOwed(db, DEMO_ACCOUNT_ID, nowMs),
    accountMoneyCurrency(db, DEMO_ACCOUNT_ID),
    listDisputesPage(db, DEMO_ACCOUNT_ID, 1, PREVIEW_ROWS),
  ]);
  const withEvidence = await getDisputesWithEvidence(
    db,
    DEMO_ACCOUNT_ID,
    disputes.map((d) => d.id),
  );
  const stats = computeDisputeStatsFromGroups(groups);
  const winRate = winRateCard(stats);

  const rows = disputes.map((d): PreviewDisputeRow => {
    const resolved = isDisputeResolved(d.state);
    const days = resolved ? null : daysUntilDeadline(d.evidenceDeadline, nowMs);
    const status = disputeListStatus({
      state: d.state,
      submittedBy: d.submittedBy,
      hasEvidence: withEvidence.has(d.id),
      stripeStatus: d.status,
    });
    return {
      id: d.id,
      customer: d.customerName || d.customerEmail || "Unknown",
      email: d.customerName ? d.customerEmail : null,
      amount: formatMoney(d.amountCents, d.currency),
      reason: humanizeDisputeReason(d.reason),
      stateLabel: status.label,
      stateTone: status.tone,
      resolved,
      deadlineDays: days,
      deadlineUrgency: deadlineUrgency(days),
      deadlineDate: formatDate(d.evidenceDeadline, { style: "monthDay" }) ?? "",
      triage:
        d.triageRecommendation === "fight" || d.triageRecommendation === "accept"
          ? { recommendation: d.triageRecommendation, confidence: d.triageConfidence }
          : null,
    };
  });

  // The evidence preview: the newest open dispute with evidence staged, read as its detail page reads it.
  const staged = rows.find((r) => !r.resolved && withEvidence.has(r.id));
  const detail = staged ? await getDisputeDetail(db, DEMO_ACCOUNT_ID, staged.id) : null;
  let evidence: PreviewEvidence | null = null;
  if (staged && detail) {
    const { structured, narrative } = splitEvidence(detail.evidence, false);
    evidence = {
      customer: staged.customer,
      amount: staged.amount,
      reason: staged.reason,
      fields: structured.map((f) => ({
        label: evidenceFieldLabel(f.fieldName),
        text: evidenceFieldText(f),
      })),
      narrative,
    };
  }

  return {
    stats: {
      openCount: stats.openCount,
      atStake: formatAmounts(groupSumByCurrency(stats.atStakeParts), { currency }),
      submittedByFoxhound: stats.submittedByFoxhoundCount,
      feesOwed: formatAmounts(groupSumByCurrency(feesOwed), { currency }),
      winRate: winRate.value,
      winRateSubtext: winRate.subtext,
    },
    rows,
    evidence,
  };
}
