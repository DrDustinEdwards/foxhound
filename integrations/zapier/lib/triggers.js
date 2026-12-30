const { api } = require("./api");

/** One event as flat fields: a Zap's steps name customer_email, not data.customer.email. */
const flatten = ({ id, type, timestamp, data }) => {
  const { id: subjectId, object, customer, recovered, ...fields } = data;
  return {
    id,
    type,
    happened_at: timestamp,
    [`${object}_id`]: subjectId,
    customer_id: customer.id,
    customer_email: customer.email,
    customer_name: customer.name,
    ...fields,
    ...(fields.amount_decimal ? { amount_decimal: Number(fields.amount_decimal) } : {}),
    ...(recovered ? { recovered_amount_text: recovered.amount_text } : {}),
  };
};
const customer = {
  customer_id: "cus_9s6XKzkNRiz8i3",
  customer_email: "ada@example.com",
  customer_name: "Ada Lovelace",
};
const money = { amount: 2400, currency: "usd", amount_text: "$24.00", amount_decimal: 24 };
const link = "https://foxhoundapp.com/open?account=example&to=%2Fconsole";

const CUSTOMER_FIELDS = [
  { key: "customer_id", label: "Stripe Customer ID" },
  { key: "customer_email", label: "Customer Email" },
  { key: "customer_name", label: "Customer Name" },
];
const MONEY_FIELDS = [
  { key: "amount_text", label: "Amount" },
  { key: "amount_decimal", label: "Amount (Number)", type: "number" },
  { key: "amount", label: "Amount (Smallest Unit)", type: "integer" },
  { key: "currency", label: "Currency" },
];
const field = (key, label, type = "string") => ({ key, label, type });
const PAGE = field("url", "Page in Foxhound");

/** What each kind of subject carries: a made-up example, and its fields' names. */
const PAYMENT = {
  sample: {
    payment_id: "7d2c9e1a",
    ...customer,
    status: "active",
    ...money,
    stripe_id: "in_1MtHbELkdIwHu7ixl4OzzPMv",
    plan: "Pro",
    decline_code: "insufficient_funds",
    decline_category: "soft",
    failed_at: "2026-01-05T15:04:05.000Z",
    recovered_at: null,
    url: link,
  },
  fields: [
    field("payment_id", "Payment ID"),
    ...CUSTOMER_FIELDS,
    field("status", "Status"),
    ...MONEY_FIELDS,
    field("stripe_id", "Stripe Invoice or Payment ID"),
    field("plan", "Plan"),
    field("decline_code", "Decline Code"),
    field("decline_category", "Decline Type"),
    field("failed_at", "Failed At", "datetime"),
    field("recovered_at", "Recovered At", "datetime"),
    field("recovered_amount_text", "Recovered Amount"),
    PAGE,
  ],
};
const RECOVERED = {
  ...PAYMENT,
  sample: {
    ...PAYMENT.sample,
    status: "recovered",
    recovered_at: "2026-01-08T09:30:00.000Z",
    recovered_amount_text: "$24.00",
  },
};
const DISPUTE = {
  sample: {
    dispute_id: "b41f0c77",
    ...customer,
    status: "pending_review",
    ...money,
    stripe_id: "dp_1MtJUT2eZvKYlo2CNaw2HvEv",
    reason: "product_not_received",
    respond_by: "2026-01-19T23:59:59.000Z",
    opened_at: "2026-01-05T15:04:05.000Z",
    submitted_at: null,
    resolved_at: null,
    url: link,
  },
  fields: [
    field("dispute_id", "Dispute ID"),
    ...CUSTOMER_FIELDS,
    field("status", "Status"),
    ...MONEY_FIELDS,
    field("stripe_id", "Stripe Dispute ID"),
    field("reason", "Reason"),
    field("respond_by", "Respond By", "datetime"),
    field("opened_at", "Opened At", "datetime"),
    field("submitted_at", "Response Submitted At", "datetime"),
    field("resolved_at", "Resolved At", "datetime"),
    PAGE,
  ],
};
const resolved = (status) => ({
  ...DISPUTE,
  sample: { ...DISPUTE.sample, status, resolved_at: "2026-03-02T12:00:00.000Z" },
});
const CARD = {
  sample: {
    card_id: "e90a5b32",
    ...customer,
    brand: "visa",
    last4: "4242",
    expires_month: 1,
    expires_year: 2027,
    url: link,
  },
  fields: [
    field("card_id", "Card Alert ID"),
    ...CUSTOMER_FIELDS,
    field("brand", "Card Brand"),
    field("last4", "Card Last 4"),
    field("expires_month", "Expires Month", "integer"),
    field("expires_year", "Expires Year", "integer"),
    PAGE,
  ],
};
const WIN_BACK = {
  sample: {
    win_back_id: "1c3d5e7f",
    ...customer,
    ...money,
    plan: "Pro",
    canceled_at: "2025-12-01T10:00:00.000Z",
    returned_at: "2026-01-05T15:04:05.000Z",
    url: link,
  },
  fields: [
    field("win_back_id", "Win-Back ID"),
    ...CUSTOMER_FIELDS,
    ...MONEY_FIELDS,
    field("plan", "Plan"),
    field("canceled_at", "Canceled At", "datetime"),
    field("returned_at", "Returned At", "datetime"),
    PAGE,
  ],
};

const trigger = (type, noun, label, description, { sample, fields }) => ({
  key: type.replace(".", "_"),
  noun,
  display: { label, description },
  operation: {
    type: "hook",
    performSubscribe: async (z, bundle) =>
      (
        await z.request({
          method: "POST",
          url: api("webhooks"),
          body: { url: bundle.targetUrl, events: [type] },
        })
      ).data,
    performUnsubscribe: async (z, bundle) => {
      const response = await z.request({
        method: "DELETE",
        url: api(`webhooks/${bundle.subscribeData.id}`),
        skipThrowForStatus: true,
      });
      // Already gone in Foxhound, alone or with its key: there is nothing left to end.
      if (response.status !== 404 && response.status !== 401) response.throwForStatus();
      return {};
    },
    // Foxhound's test button sends a "test" event, which no Zap asked for.
    perform: (z, bundle) =>
      bundle.cleanedRequest.type === type ? [flatten(bundle.cleanedRequest)] : [],
    performList: async (z) =>
      (await z.request({ url: api(`events/${type}/recent`) })).data.events.map(flatten),
    sample: { id: "0f8e6d4c", type, happened_at: "2026-01-05T15:04:05.000Z", ...sample },
    outputFields: [
      field("id", "Event ID"),
      field("type", "Event Type"),
      field("happened_at", "Happened At", "datetime"),
      ...fields,
    ],
  },
});

const list = [
  trigger(
    "payment.failed",
    "Payment",
    "Payment Failed",
    "Triggers when a customer's payment fails.",
    PAYMENT,
  ),
  trigger(
    "payment.recovered",
    "Payment",
    "Payment Recovered",
    "Triggers when a failed payment is paid.",
    RECOVERED,
  ),
  trigger(
    "payment.unrecovered",
    "Payment",
    "Payment Not Recovered",
    "Triggers when recovery ends and the payment is still unpaid.",
    {
      ...PAYMENT,
      sample: { ...PAYMENT.sample, status: "failed_unrecovered" },
    },
  ),
  trigger(
    "dispute.opened",
    "Dispute",
    "New Dispute",
    "Triggers when a customer disputes a charge.",
    DISPUTE,
  ),
  trigger(
    "dispute.due_soon",
    "Dispute",
    "Dispute Response Due Soon",
    "Triggers three days, then one day, before a dispute's response is due.",
    DISPUTE,
  ),
  trigger(
    "dispute.won",
    "Dispute",
    "Dispute Won",
    "Triggers when a dispute is decided in your favor.",
    resolved("resolved_won"),
  ),
  trigger(
    "dispute.lost",
    "Dispute",
    "Dispute Lost",
    "Triggers when a dispute is decided against you.",
    resolved("resolved_lost"),
  ),
  trigger(
    "card.expiring",
    "Card",
    "Card Expiring",
    "Triggers when a subscriber's card is about to expire.",
    CARD,
  ),
  trigger(
    "customer.won_back",
    "Customer",
    "Customer Won Back",
    "Triggers when a canceled customer subscribes again.",
    WIN_BACK,
  ),
];

exports.triggers = Object.fromEntries(list.map((t) => [t.key, t]));
