import { appOrigin } from "~/lib/app-origin";
import { RETENTION_DISPUTE_FILES_DAYS } from "~/lib/constants";
import { customerByEmail } from "~/lib/integrations/customer.server";
import {
  getAlertsView,
  getCustomerHealthDetail,
  getReportsArchive,
} from "~/lib/intelligence/views.server";
import {
  listActionableRecommendations,
  RECOMMENDATIONS_PAGE_SIZE,
} from "~/lib/intelligence/recommendations.server";
import { getChurnView } from "~/lib/intelligence/trends.server";
import { listCustomerDirectory, listCustomerTiers } from "~/lib/intelligence/directory.server";

import { type McpTool, ToolInputError } from "./registry";
import {
  result,
  READ,
  stringArg,
  CURSOR_PROPERTY,
  cursorOffset,
  pageCount,
  pageInfo,
} from "./tool-input";

export const LIST_CUSTOMERS_TOOL: McpTool = {
  name: "foxhound_list_customers",
  title: "List customers",
  description:
    "List this account's customers with health score, plan tier and MRR, lowest health first, plus the plan tiers present. tier filters to one plan tier. Paginated, 50 a page: pass next_cursor back to read on. Names are never returned and emails are masked; the Stripe customer id is the key for foxhound_get_customer.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      tier: {
        type: "string",
        description: "Only customers on this plan tier, as listed in tiers.",
      },
      cursor: CURSOR_PROPERTY,
    },
    required: [],
  },
  outputSchema: result(
    ["customers", "total", "total_mrr_cents", "tiers", "has_more", "next_cursor"],
    ["customers", "has_more"],
  ),
  annotations: READ,
  scope: "read",
  execute: async (ctx, args) => {
    const tool = "foxhound_list_customers";
    const page = cursorOffset(tool, args);
    const [result, tiers] = await Promise.all([
      // No search on purpose: it matches customer names, so it would let an agent confirm a guessed name.
      listCustomerDirectory(ctx.db, ctx.accountId, {
        search: null,
        tier: stringArg(args, "tier"),
        healthBand: null,
        sort: "health_asc",
        page,
      }),
      listCustomerTiers(ctx.db, ctx.accountId),
    ]);
    const customers = page > result.totalPages ? [] : result.customers;
    return {
      customers,
      total: result.totalCount,
      total_mrr_cents: result.totalMrrCents,
      tiers,
      ...pageInfo(tool, page, result.totalPages),
    };
  },
};

export const GET_CUSTOMER_TOOL: McpTool = {
  name: "foxhound_get_customer",
  title: "Get one customer",
  description: `Read one of this account's customers. With stripe_customer_id: health score, its factors, its history and the churn predictions, with when they became a customer, their current plan name and tier, monthly MRR contribution and lifetime value (null until Foxhound computes it). The name is never returned and the email is masked. Customer ids come from foxhound_list_customers. With email, when the merchant names a customer by address: that exact address's failed payments and disputes, newest first, 10 of each at most, with a link to each, and an expiring card. A dispute closed more than ${RETENTION_DISPUTE_FILES_DAYS} days ago is not found by email, because Foxhound has deleted its customer details. may_have_older says a list is full, so older ones may exist: never total it as the whole history. Pass one or the other.`,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      stripe_customer_id: {
        type: "string",
        description: "The Stripe customer id, from foxhound_list_customers.",
      },
      email: {
        type: "string",
        description: "The customer's whole email address, as the merchant gave it.",
      },
    },
    required: [],
  },
  outputSchema: result(["customer", "payments", "disputes", "expiring_card", "may_have_older"], []),
  annotations: READ,
  scope: "read",
  execute: async (ctx, args) => {
    const email = stringArg(args, "email");
    const customerId = stringArg(args, "stripe_customer_id");
    if ((email === null) === (customerId === null)) {
      throw new ToolInputError("Pass stripe_customer_id or email, one of them.");
    }
    if (customerId === null) {
      if (!email!.includes("@"))
        throw new ToolInputError("Pass the customer's whole email address.");
      const { payments, disputes, expiringCard, mayHaveOlder } = await customerByEmail(
        ctx.db,
        ctx.accountId,
        appOrigin(ctx.env),
        email!,
        ctx.now,
      );
      return {
        payments,
        disputes,
        expiring_card: expiringCard,
        may_have_older: mayHaveOlder,
      };
    }
    const customer = await getCustomerHealthDetail(ctx.db, ctx.accountId, customerId, {
      forAgent: true,
    });
    if (!customer) {
      throw new ToolInputError(
        `No customer ${customerId} on this account. Take an id from foxhound_list_customers.`,
      );
    }
    return { customer };
  },
};

export const GET_INTELLIGENCE_TOOL: McpTool = {
  name: "foxhound_get_intelligence",
  title: "Churn, alerts, recommendations and reports",
  description:
    "Read this account's subscription intelligence. view churn (the default): churn bands, the churn chart series, the highest-risk customers, and the metric alerts with their recent firings; alert ids from here are the ones foxhound_manage_alerts takes. view recommendations: customers with a recommended next action, largest MRR first, 50 a page (pass next_cursor back to read on). view reports: the monthly narrative reports, newest first, with Stripe customer ids in place of names. Read only: dismissing or snoozing a recommendation is not offered.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      view: {
        type: "string",
        enum: ["churn", "recommendations", "reports"],
        description: "What to read. Defaults to churn.",
      },
      cursor: CURSOR_PROPERTY,
    },
    required: [],
  },
  outputSchema: result(
    [
      "churn",
      "alerts",
      "alert_history",
      "recommendations",
      "reports",
      "total",
      "has_more",
      "next_cursor",
    ],
    [],
  ),
  annotations: READ,
  scope: "read",
  execute: async (ctx, args) => {
    const tool = "foxhound_get_intelligence";
    const view = stringArg(args, "view") ?? "churn";
    if (view === "recommendations") {
      const page = cursorOffset(tool, args);
      const { rows, totalCount } = await listActionableRecommendations(ctx.db, ctx.accountId, page);
      return {
        recommendations: rows.map((r) => ({
          stripeCustomerId: r.stripeCustomerId,
          planName: r.planName,
          mrrContributionCents: r.mrrContributionCents,
          currency: r.currency,
          healthScore: r.healthScore,
          recommendedAction: r.recommendedAction,
        })),
        total: totalCount,
        ...pageInfo(tool, page, pageCount(totalCount, RECOMMENDATIONS_PAGE_SIZE)),
      };
    }
    if (view === "reports") {
      const reports = await getReportsArchive(ctx.db, ctx.accountId, { forAgent: true });
      return {
        reports: reports.map((r) => ({
          id: r.id,
          reportMonth: r.reportMonth,
          generatedAt: r.generatedAt,
          narrative: r.narrative,
        })),
      };
    }
    if (view !== "churn") {
      throw new ToolInputError("view must be one of churn, recommendations or reports.");
    }
    const [churn, alerts] = await Promise.all([
      getChurnView(ctx.db, ctx.accountId, ctx.now.getTime()),
      getAlertsView(ctx.db, ctx.accountId),
    ]);
    return { churn, alerts: alerts.alerts, alert_history: alerts.history };
  },
};
