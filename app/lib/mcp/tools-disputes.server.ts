import {
  getDisputeDetail,
  listDisputesPage,
  readDisputeAutoSubmit,
  readDisputeSettings,
  type DisputeRow,
} from "~/lib/disputes/queries.server";
import { type DisputeState, RETENTION_DISPUTE_FILES_DAYS } from "~/lib/constants";
import {
  answeredInStripe,
  canApproveDispute,
  DISPUTE_AUTO_SUBMIT_HOURS,
} from "~/lib/disputes/approval";
import { readAutoSubmitDueAt } from "~/lib/disputes/auto-submit.server";
import { disputeDetailsNotKept } from "~/lib/disputes/labels";
import { EVIDENCE_FILE_FIELD, evidenceFileKind } from "~/lib/disputes/evidence-files";
import { evidenceNeeds } from "~/lib/disputes/evidence-needs";

import { maskEmail } from "./redact";
import { type McpTool, type McpToolContext, ToolInputError } from "./registry";
import {
  result,
  READ,
  stringArg,
  CURSOR_PROPERTY,
  cursorOffset,
  pageCount,
  pageInfo,
  pageUrl,
} from "./tool-input";

/** An allowlist PICK, not the row: the table holds customerIp, billingAddress, model-written text and purchase
 *  history. Only the first two are also redacted at the boundary; this projection is the ONLY cover for the rest. */
function disputeForAgent(ctx: McpToolContext, row: DisputeRow) {
  return {
    id: row.id,
    stripeDisputeId: row.stripeDisputeId,
    stripeChargeId: row.stripeChargeId,
    stripeCustomerId: row.stripeCustomerId,
    customerEmail: row.customerEmail,
    detailsNotKept: disputeDetailsNotKept(row, ctx.now.getTime()),
    amountCents: row.amountCents,
    currency: row.currency,
    reason: row.reason,
    status: row.status,
    state: row.state,
    outcome: row.outcome,
    outcomeAmountCents: row.outcomeAmountCents,
    evidenceDeadline: row.evidenceDeadline,
    submittedAt: row.submittedAt,
    answeredInStripe: answeredInStripe(row),
    resolvedAt: row.resolvedAt,
    createdAt: row.createdAt,
    smartDisputesStatus: row.smartDisputesStatus,
    triageRecommendation: row.triageRecommendation,
    triageConfidence: row.triageConfidence,
    resolvedFeeCents: row.resolvedFeeCents,
    resolvedFeeCurrency: row.resolvedFeeCurrency,
    resolvedFeeError: row.resolvedFeeError,
    url: pageUrl(ctx, `/disputes/${row.id}`),
  };
}

const DISPUTE_PAGE_SIZE = 25;

export const LIST_DISPUTES_TOOL: McpTool = {
  name: "foxhound_list_disputes",
  title: "Disputes and auto-submit",
  description: `List this account's disputes, newest first, with state, amount, evidence deadline, triage recommendation, answeredInStripe (the merchant already responded there, so nothing is due), detailsNotKept (Foxhound keeps no customer details or evidence on a dispute that closed more than ${RETENTION_DISPUTE_FILES_DAYS} days ago, so an empty field does not mean there was none) and url, its page in Foxhound, together with the dispute settings: whether Disputes is on, whether auto-submit is on, who turned it on and when, and the rule (an unsubmitted dispute is submitted automatically when its deadline is within a day). Paginated, 25 a page: pass next_cursor back to read on. Pass dispute_id for one dispute in full: its evidence fields (names and sizes, not the text), the approval trail that says whether a person or auto-submit approved the submission, the money Stripe withdrew and reinstated, when auto-submit will act on it (null when it will not), and missing_files (the files that most help answer this dispute reason and are not on it yet; empty once it takes no more). Read only: the merchant adds files, approves the response or accepts the dispute on its page.`,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      dispute_id: {
        type: "string",
        description: "One dispute's id, from an earlier answer. Omit to list disputes.",
      },
      cursor: CURSOR_PROPERTY,
    },
    required: [],
  },
  outputSchema: result(
    ["disputes", "dispute", "settings", "auto_submit", "total", "has_more", "next_cursor"],
    [],
  ),
  annotations: READ,
  scope: "read",
  execute: async (ctx, args) => {
    const tool = "foxhound_list_disputes";
    const [settings, autoSubmit] = await Promise.all([
      readDisputeSettings(ctx.db, ctx.accountId),
      readDisputeAutoSubmit(ctx.db, ctx.accountId),
    ]);
    const autoSubmitState = {
      enabled: autoSubmit.enabled,
      turned_on_by: maskEmail(autoSubmit.optedInByEmail),
      turned_on_at: autoSubmit.optedInAt,
      submits_hours_before_deadline: DISPUTE_AUTO_SUBMIT_HOURS,
    };
    const disputeId = stringArg(args, "dispute_id");
    if (disputeId !== null) {
      const detail = await getDisputeDetail(ctx.db, ctx.accountId, disputeId);
      if (!detail) {
        throw new ToolInputError(
          `No dispute ${disputeId} on this account. Omit dispute_id to list this account's disputes.`,
        );
      }
      const { dispute, evidence, approval, funds } = detail;
      const unsubmitted =
        dispute.submittedAt === null && approval === null && !answeredInStripe(dispute);
      const takesFiles = unsubmitted && canApproveDispute(dispute.state as DisputeState);
      // A file Stripe already holds is stored under its kind.
      const held = new Set(
        evidence.map((e) =>
          e.fieldName === EVIDENCE_FILE_FIELD
            ? evidenceFileKind(e.fieldValue)
            : e.fromStripe && e.fieldName,
        ),
      );
      return {
        dispute: {
          ...disputeForAgent(ctx, dispute),
          // Field names and lengths only: the text can name the customer.
          evidence: evidence.map((e) => ({
            field: e.fieldName,
            characters: e.fieldValue.length,
            staged_at: e.createdAt,
          })),
          approval: approval
            ? {
                approved_at: approval.approvedAt,
                approved_by: maskEmail(approval.approvedByEmail),
                automatic: approval.standingOptInAt !== null,
                standing_opt_in_at: approval.standingOptInAt,
              }
            : null,
          funds,
          missing_files: takesFiles
            ? evidenceNeeds(dispute.reason).filter((need) => !held.has(need.kind))
            : [],
          auto_submit_due_at: unsubmitted
            ? await readAutoSubmitDueAt(ctx.db, ctx.accountId, disputeId, ctx.now)
            : null,
        },
        settings,
        auto_submit: autoSubmitState,
      };
    }
    const page = cursorOffset(tool, args);
    const { rows, total } = await listDisputesPage(ctx.db, ctx.accountId, page, DISPUTE_PAGE_SIZE);
    return {
      disputes: rows.map((row) => disputeForAgent(ctx, row)),
      settings,
      auto_submit: autoSubmitState,
      total,
      ...pageInfo(tool, page, pageCount(total, DISPUTE_PAGE_SIZE)),
    };
  },
};
