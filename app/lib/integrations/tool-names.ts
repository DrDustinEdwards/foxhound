// The words Settings, Integrations uses for the tools that connect by signing in.

export const TOOL_NAMES = { slack: "Slack", intercom: "Intercom" } as const;
export const isSignInTool = (value: string | null): value is keyof typeof TOOL_NAMES =>
  value !== null && Object.hasOwn(TOOL_NAMES, value);

export const OWNER_ONLY = "Only the account owner can manage integrations.";

/** A canceled account's keys, webhooks and connections do nothing, so none is made for it. */
export const CANCELED_ACCOUNT =
  "This account is canceled. Switch to an open account at the top of the page and try again.";

/** What coming back from a tool says. */
export const OUTCOMES: Record<string, (tool: string) => string> = {
  connected: (tool) => `${tool} is connected.`,
  canceled: (tool) => `${tool} was not connected.`,
  refused: (tool) => `${tool} did not accept the connection. Try again.`,
  expired: () => "That took too long, or was started in another browser. Try again.",
  switched: () => "You changed accounts on the way. Try again.",
  taken: (tool) => `That ${tool} connection belongs to another Foxhound account.`,
  full: () => "This account has as many connections as it can. Remove one first.",
  owner: () => OWNER_ONLY,
  closed: () => CANCELED_ACCOUNT,
};

export const KIND_LABELS: Record<string, string> = {
  webhook: "Webhook",
  ...TOOL_NAMES,
};

/** For a tool that would not let Foxhound remove itself. */
export const removedHere = (kind: string) =>
  `Removed. ${KIND_LABELS[kind]} may still list Foxhound: remove it in ${KIND_LABELS[kind]}'s own app settings.`;

/** The buttons that connect each, as a label and the address's query. */
export const CONNECT_LINKS = {
  slack: [["Add to Slack", ""]],
  intercom: [
    ["Connect Intercom", ""],
    ["Connect Intercom (Europe)", "?region=eu"],
    ["Connect Intercom (Australia)", "?region=au"],
  ],
} as const;
