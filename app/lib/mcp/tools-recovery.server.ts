import { getRecoveryStats } from "~/lib/dashboard/stats.server";
import { latestCleanClick } from "~/lib/recovery/attribution";
import { isCardExpired, isCardExpiringSoon } from "~/lib/recovery/expiring-card";
import {
  getFailedPaymentDetail,
  listFilteredFailedPayments,
  type FailedPaymentPageSize,
  type RecoveryStepRow,
} from "~/lib/recovery/queries.server";
import {
  countExpiringCardAlerts,
  countWinbackSequences,
  listExpiringCardAlerts,
  listWinbackSequences,
} from "~/lib/recovery/step-queries.server";

import { maskEmailsInText } from "./redact";
import { type McpTool, ToolInputError } from "./registry";
import {
  type ToolArgs,
  result,
  READ,
  stringArg,
  required,
  CURSOR_PROPERTY,
  cursorOffset,
  pageInfo,
  pageCount,
  pageUrl,
} from "./tool-input";

/** A plan name is the merchant's own words, which can hold an address the field redactor never sees. */
function maskPlanName<T extends { planName: string | null }>(row: T): T {
  return { ...row, planName: row.planName && maskEmailsInText(row.planName) };
}

/** A pick: the row carries the email Foxhound wrote (greeting by name) and error text that can carry an address. */
function stepForAgent(row: RecoveryStepRow) {
  return {
    id: row.id,
    stepType: row.stepType,
    stepNumber: row.stepNumber,
    scheduledAt: row.scheduledAt,
    executedAt: row.executedAt,
    result: row.result,
    retryResult: row.retryResult,
    attemptCount: row.attemptCount,
    nextRetryAt: row.nextRetryAt,
    openedAt: row.openedAt,
    clickedAt: latestCleanClick(row),
    emailOpenedCount: row.emailOpenedCount,
    emailClickedCount: row.emailClickedCount,
    abVariant: row.abVariant,
  };
}

const RECOVERY_LIST_PAGE_SIZE = 25;
const pageWindow = (page: number) => ({
  limit: RECOVERY_LIST_PAGE_SIZE,
  offset: (page - 1) * RECOVERY_LIST_PAGE_SIZE,
});
const PAYMENT_PAGE_SIZES = [10, 25, 50, 100] as const;
function paymentPageSize(args: ToolArgs): FailedPaymentPageSize {
  const raw = args["page_size"];
  if (raw === undefined) return 25;
  if (typeof raw === "number" && (PAYMENT_PAGE_SIZES as readonly number[]).includes(raw)) {
    return raw as FailedPaymentPageSize;
  }
  throw new ToolInputError(`page_size must be one of ${PAYMENT_PAGE_SIZES.join(", ")}.`);
}

export const LIST_PAYMENTS_TOOL: McpTool = {
  name: "foxhound_list_payments",
  title: "List failed payments",
  description:
    "List this account's failed payments, newest first, with amount, decline category and recovery status. Filter by status or decline category. Paginated: pass next_cursor back to read on. Customer emails are masked and no name is returned. The ids here are the ones foxhound_get_payment takes for one payment's recovery steps.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      status: {
        type: "string",
        description:
          "Only payments in this recovery status, one of active, recovered, failed_unrecovered, or cancelled.", // codespell:ignore the stored value
      },
      decline_category: {
        type: "string",
        description:
          "Only payments with this decline category, for example soft, expired, network or fraud.",
      },
      page_size: {
        type: "integer",
        enum: [...PAYMENT_PAGE_SIZES],
        description: "Rows per page. Defaults to 25.",
      },
      cursor: CURSOR_PROPERTY,
    },
    required: [],
  },
  outputSchema: result(["payments", "total", "has_more", "next_cursor"], ["payments", "has_more"]),
  annotations: READ,
  scope: "read",
  execute: async (ctx, args) => {
    const tool = "foxhound_list_payments";
    const page = cursorOffset(tool, args);
    const pageSize = paymentPageSize(args);
    const result = await listFilteredFailedPayments(ctx.db, ctx.accountId, {
      search: null,
      declineCategory: stringArg(args, "decline_category"),
      detectedAfterMs: null,
      amountMinCents: null,
      amountMaxCents: null,
      status: stringArg(args, "status"),
      sort: "newest",
      page,
      pageSize,
    });
    // The helper clamps a page past the end to the last page; for a cursor, past the end is empty.
    const payments = page > result.totalPages ? [] : result.payments;
    return {
      payments: payments.map(maskPlanName),
      total: result.totalCount,
      ...pageInfo(tool, page, result.totalPages),
    };
  },
};

export const GET_PAYMENT_TOOL: McpTool = {
  name: "foxhound_get_payment",
  title: "Get one failed payment",
  description:
    "Read one of this account's failed payments with its recovery steps in order (what ran, when and how the customer engaged; never the email text), the recovery if there was one, the same customer's previous failures and any open disputes. Payment ids come from foxhound_list_payments. url is its page in Foxhound, where the merchant can send the next step now, stop recovery or mark it paid; no tool does those.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      payment_id: {
        type: "string",
        description: "The failed payment's id, from foxhound_list_payments.",
      },
    },
    required: ["payment_id"],
  },
  outputSchema: result(["steps", "url"]),
  annotations: READ,
  scope: "read",
  execute: async (ctx, args) => {
    const paymentId = required(args, "payment_id", "Take one from foxhound_list_payments.");
    const detail = await getFailedPaymentDetail(ctx.db, ctx.accountId, paymentId);
    if (!detail) {
      throw new ToolInputError(
        `No failed payment ${paymentId} on this account. Take an id from foxhound_list_payments.`,
      );
    }
    return {
      ...detail,
      failedPayment: maskPlanName(detail.failedPayment),
      steps: detail.steps.map(stepForAgent),
      url: pageUrl(ctx, `/recovery/payments/${paymentId}`),
    };
  },
};

export const GET_RECOVERY_TOOL: McpTool = {
  name: "foxhound_get_recovery",
  title: "Recovery performance, win-back and expiring cards",
  description:
    "Read how recovery is doing. view summary (the default): failed payments active and total, the recovery rate, revenue recovered, the billable subset and the fee that would be owed, per currency. view winback: customers who canceled and Foxhound's win-back sequence for each, newest first, 25 a page. view expiring_cards: cards that are expiring or have expired, and trials about to end with no card on file (reason no_payment_method, with the trial's end month), soonest first, 25 a page, with whether each card has already expired and whether the customer was alerted. Paginated views take next_cursor. Customer emails are masked and no name is returned. Read only: cannot start, pause, resume or cancel a sequence or send an alert; foxhound_list_payments and foxhound_get_payment cover the failed payments themselves.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      view: {
        type: "string",
        enum: ["summary", "winback", "expiring_cards"],
        description: "What to read. Defaults to summary.",
      },
      cursor: CURSOR_PROPERTY,
    },
    required: [],
  },
  outputSchema: result(["stats", "sequences", "cards", "total", "has_more", "next_cursor"], []),
  annotations: READ,
  scope: "read",
  execute: async (ctx, args) => {
    const tool = "foxhound_get_recovery";
    const view = stringArg(args, "view") ?? "summary";
    if (view === "summary") {
      return { stats: await getRecoveryStats(ctx.db, ctx.accountId, ctx.now.getTime()) };
    }
    const page = cursorOffset(tool, args);
    if (view === "winback") {
      const total = await countWinbackSequences(ctx.db, ctx.accountId);
      const items = await listWinbackSequences(ctx.db, ctx.accountId, pageWindow(page));
      return {
        sequences: items.map((r) => ({
          id: r.id,
          stripeCustomerId: r.stripeCustomerId,
          customerEmail: r.customerEmail,
          planName: r.planName && maskEmailsInText(r.planName),
          amountCents: r.amountCents,
          currency: r.currency,
          status: r.status,
          createdAt: r.createdAt,
          resolvedAt: r.resolvedAt,
          reactivatedAt: r.reactivatedAt,
        })),
        total,
        ...pageInfo(tool, page, pageCount(total, RECOVERY_LIST_PAGE_SIZE)),
      };
    }
    if (view === "expiring_cards") {
      const total = await countExpiringCardAlerts(ctx.db, ctx.accountId);
      const items = await listExpiringCardAlerts(ctx.db, ctx.accountId, {
        includeNoPaymentMethod: true,
        window: pageWindow(page),
      });
      return {
        cards: items.map((r) => ({
          id: r.id,
          stripeCustomerId: r.stripeCustomerId,
          customerEmail: r.customerEmail,
          reason: r.reason,
          // A trial with nothing to charge has no card: its month and year are the trial's end.
          ...(r.reason === "no_payment_method"
            ? { trialEndsMonth: r.expiresMonth, trialEndsYear: r.expiresYear }
            : {
                cardBrand: r.cardBrand,
                cardLast4: r.cardLast4,
                expiresMonth: r.expiresMonth,
                expiresYear: r.expiresYear,
                expired: isCardExpired(r.expiresYear, r.expiresMonth, ctx.now),
                expiringSoon: isCardExpiringSoon(r.expiresYear, r.expiresMonth, ctx.now),
              }),
          alertSentAt: r.alertSentAt,
        })),
        total,
        ...pageInfo(tool, page, pageCount(total, RECOVERY_LIST_PAGE_SIZE)),
      };
    }
    throw new ToolInputError("view must be one of summary, winback or expiring_cards.");
  },
};
