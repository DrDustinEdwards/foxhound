// Foxhound in an EmDash site's admin: one page and one dashboard widget, drawn by EmDash from the blocks returned here
// (https://docs.emdashcms.com/plugins/creating-plugins/block-kit/). It reads the Worker's /api/v1 with an integration
// key, which EmDash keeps encrypted.

const FOXHOUND = "https://foxhoundapp.com";

/** The parts of EmDash's plugin context this uses. */
interface Context {
  settings: {
    get: (key: string) => Promise<string | null>;
    set: (key: string, value: string) => Promise<void>;
    delete: (key: string) => Promise<boolean>;
  };
  http: { fetch: (url: string, init: RequestInit) => Promise<Response> };
}

interface Payment {
  customer: { name: string | null; email: string | null };
  amount_text: string;
  status: string;
  failed_at: string;
  url: string;
}

interface Dispute extends Payment {
  respond_by: string | null;
}

interface Progress {
  caption: string;
  line: { image: string; words: string } | null;
  next: { what: string; at: string } | null;
}

const PAYMENT_STATUS: Record<string, string> = {
  active: "Being recovered",
  waiting: "Waiting",
  recovered: "Recovered",
  failed_unrecovered: "Not recovered",
  cancelled: "Stopped",
};

const DISPUTE_STATUS: Record<string, string> = {
  submitted: "Submitted",
  resolved_won: "Won",
  resolved_lost: "Lost",
  inquiry_closed: "Closed",
};

const day = (at: string) =>
  new Date(at).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" });

/** The API's answer, or null when it does not know the key. */
async function read<T>(ctx: Context, key: string, path: string): Promise<T | null> {
  const response = await ctx.http.fetch(`${FOXHOUND}/api/v1/${path}`, {
    headers: { Authorization: `Bearer ${key}` },
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(`Foxhound answered ${response.status}`);
  return (await response.json()) as T;
}

const recent = async <T>(ctx: Context, key: string, type: string, limit: number) =>
  (
    await read<{ events: { data: T }[] }>(ctx, key, `events/${type}/recent?limit=${limit}`)
  )?.events.map(({ data }) => data);

const open = (url: string) => ({
  type: "link",
  label: "Open",
  target: { kind: "external", url },
  appearance: "inline",
});

const table = (block_id: string, columns: [string, string][], rows: object[], empty: string) => ({
  type: "table",
  block_id,
  page_action_id: block_id,
  columns: [
    ...columns.map(([key, label]) => ({ key, label })),
    { key: "open", label: "", format: "element" },
  ],
  rows,
  empty_text: empty,
});

const payments = (rows: Payment[]) =>
  table(
    "payments",
    [
      ["customer", "Customer"],
      ["amount", "Amount"],
      ["failed", "Failed"],
      ["status", "Status"],
    ],
    rows.map((row) => ({
      customer: row.customer.name ?? row.customer.email ?? "",
      amount: row.amount_text,
      failed: day(row.failed_at),
      status: PAYMENT_STATUS[row.status] ?? row.status,
      open: open(row.url),
    })),
    "No failed payments.",
  );

const disputes = (rows: Dispute[]) =>
  table(
    "disputes",
    [
      ["customer", "Customer"],
      ["amount", "Amount"],
      ["status", "Status"],
    ],
    rows.map((row) => ({
      customer: row.customer.name ?? row.customer.email ?? "",
      amount: row.amount_text,
      status:
        DISPUTE_STATUS[row.status] ??
        (row.respond_by ? `Respond by ${day(row.respond_by)}` : "Open"),
      open: open(row.url),
    })),
    "No disputes.",
  );

const connect = (notice?: string) => [
  ...(notice ? [{ type: "banner", variant: "error", title: notice }] : []),
  {
    type: "section",
    text: "Foxhound recovers failed Stripe payments and answers disputes. In Foxhound, open Settings, Integrations, and choose Create key.",
  },
  {
    type: "form",
    block_id: "connect",
    fields: [{ type: "secret_input", action_id: "key", label: "Foxhound key" }],
    submit: { label: "Connect", action_id: "connect" },
  },
  {
    type: "actions",
    elements: [
      {
        type: "link",
        label: "Open Foxhound",
        target: { kind: "external", url: `${FOXHOUND}/settings/integrations?via=emdash` },
      },
    ],
  },
];

const UNKNOWN_KEY = "Foxhound does not know this key. Create a new one.";

/** The newest payment still being recovered, as Foxhound draws its steps. */
async function line(ctx: Context, key: string, rows: Payment[]) {
  const newest = rows.find(({ status, customer }) => status === "active" && customer.email);
  if (!newest) return [];
  const { email, name } = newest.customer;
  const found = await read<{ lines: { progress?: Progress }[] }>(
    ctx,
    key,
    `customers?email=${encodeURIComponent(email ?? "")}`,
  );
  const progress = found?.lines.find((row) => row.progress?.line)?.progress;
  if (!progress?.line) return [];
  const { caption, line: drawn, next } = progress;
  return [
    {
      type: "columns",
      columns: [
        [
          {
            type: "fields",
            fields: [
              { label: "Being recovered", value: `${newest.amount_text}, ${name ?? email}` },
              { label: "Why it failed", value: caption },
              ...(next ? [{ label: `Next ${next.what}`, value: day(next.at) }] : []),
            ],
          },
        ],
        [{ type: "image", url: drawn.image, alt: drawn.words }],
      ],
    },
  ];
}

async function page(ctx: Context, notice?: string) {
  const key = await ctx.settings.get("key");
  if (!key) return connect(notice);
  const [failed, disputed] = await Promise.all([
    recent<Payment>(ctx, key, "payment.failed", 20),
    recent<Dispute>(ctx, key, "dispute.opened", 20),
  ]);
  if (!failed || !disputed) return connect(UNKNOWN_KEY);
  return [
    // Disputes have a deadline, so they are not left under twenty payments.
    { type: "header", text: "Foxhound disputes" },
    disputes(disputed),
    { type: "header", text: "Foxhound failed payments" },
    ...(await line(ctx, key, failed)),
    payments(failed),
    {
      type: "actions",
      elements: [{ type: "button", action_id: "disconnect", label: "Remove key" }],
    },
  ];
}

async function widget(ctx: Context) {
  const key = await ctx.settings.get("key");
  const failed = key ? await recent<Payment>(ctx, key, "payment.failed", 5) : null;
  if (failed) return [payments(failed)];
  return [
    {
      type: "empty",
      title: key ? "Foxhound does not know this key" : "Foxhound is not connected",
      size: "sm",
      actions: [
        { type: "link", label: "Connect", target: { kind: "plugin-page", path: "/payments" } },
      ],
    },
  ];
}

async function answer(input: unknown, ctx: Context) {
  const { type, page: from, action_id, values } = input as Record<string, unknown>;
  if (type === "page_load" && String(from).startsWith("widget:")) return widget(ctx);
  if (type === "form_submit" && action_id === "connect") {
    const key = String((values as { key?: unknown } | undefined)?.key ?? "").trim();
    // Only a key Foxhound knows is kept.
    if (!key || !(await read(ctx, key, "account"))) return connect(UNKNOWN_KEY);
    await ctx.settings.set("key", key);
  }
  if (type === "block_action" && action_id === "disconnect") await ctx.settings.delete("key");
  return page(ctx);
}

export default {
  routes: {
    admin: {
      handler: async ({ input }: { input: unknown }, ctx: Context) => {
        try {
          return { blocks: await answer(input, ctx) };
        } catch {
          return {
            blocks: [
              { type: "banner", variant: "error", title: "Foxhound did not answer. Try again." },
            ],
          };
        }
      },
    },
  },
};
