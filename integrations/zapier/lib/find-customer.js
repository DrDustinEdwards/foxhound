const { api } = require("./api");

const OPEN_DISPUTE = ["draft", "pending_review", "approved", "submitted"];

/** One customer, or nothing when Foxhound has never seen them fail a payment, open a dispute, or hold an expiring card. */
const summarize = (email, { payments, disputes, expiringCard }) => {
  if (payments.length === 0 && disputes.length === 0 && !expiringCard) return [];
  const [latest] = payments;
  return [
    {
      id: email.toLowerCase(),
      email,
      // By label: a payment Foxhound is holding back is active too, and reads "Waiting".
      recovering_payments: payments.filter((p) => p.statusLabel === "Active").length,
      recent_failed_payments: payments.length,
      open_disputes: disputes.filter((d) => OPEN_DISPUTE.includes(d.state)).length,
      recent_disputes: disputes.length,
      latest_payment_status: latest ? latest.statusLabel : null,
      latest_payment_failed_at: latest ? latest.detectedAt : null,
      latest_payment_url: latest ? latest.url : null,
      card_expires: expiringCard
        ? `${String(expiringCard.month).padStart(2, "0")}/${expiringCard.year}`
        : null,
    },
  ];
};

exports.findCustomer = {
  key: "find_customer",
  noun: "Customer",
  display: {
    label: "Find Customer",
    description: "Finds a customer's failed payments, disputes, and expiring card by email.",
  },
  operation: {
    inputFields: [{ key: "email", label: "Customer Email", type: "string", required: true }],
    perform: async (z, bundle) => {
      const email = bundle.inputData.email.trim();
      const { data } = await z.request({ url: api("customers"), params: { email } });
      return summarize(email, data);
    },
    sample: {
      id: "ada@example.com",
      email: "ada@example.com",
      recovering_payments: 1,
      recent_failed_payments: 2,
      open_disputes: 0,
      recent_disputes: 0,
      latest_payment_status: "Active",
      latest_payment_failed_at: "2026-01-05T15:04:05.000Z",
      latest_payment_url: "https://foxhoundapp.com/open?account=example&to=%2Fconsole",
      card_expires: null,
    },
    outputFields: [
      { key: "email", label: "Email" },
      { key: "recovering_payments", label: "Payments Being Recovered", type: "integer" },
      { key: "recent_failed_payments", label: "Recent Failed Payments", type: "integer" },
      { key: "open_disputes", label: "Open Disputes", type: "integer" },
      { key: "recent_disputes", label: "Recent Disputes", type: "integer" },
      { key: "latest_payment_status", label: "Latest Payment Status" },
      { key: "latest_payment_failed_at", label: "Latest Payment Failed At", type: "datetime" },
      { key: "latest_payment_url", label: "Latest Payment in Foxhound" },
      { key: "card_expires", label: "Card Expires" },
    ],
  },
};
