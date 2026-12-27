import { DEMO_ACCOUNT_ID_PREFIX } from "~/lib/constants";

// `idPrefix` starts every seeded row's id for a business, so the two never share a primary key.
export interface DemoBusiness {
  accountId: string;
  name: string;
  /** No Better Auth user backs it: demo view mode injects a synthetic membership. */
  memberUserId: string;
  stripeUserId: string;
  idPrefix: string;
}

export const DEMO_ACCOUNT_ID = `${DEMO_ACCOUNT_ID_PREFIX}teamflow`;

export const DEMO_BOLT_ACCOUNT_ID = `${DEMO_ACCOUNT_ID_PREFIX}bolt`;

export const TEAMFLOW_DEMO: DemoBusiness = {
  accountId: DEMO_ACCOUNT_ID,
  name: "Teamflow",
  memberUserId: `${DEMO_ACCOUNT_ID_PREFIX}user_teamflow`,
  stripeUserId: "acct_demo_teamflow",
  idPrefix: "d",
};

export const BOLT_DEMO: DemoBusiness = {
  accountId: DEMO_BOLT_ACCOUNT_ID,
  name: "Bolt Analytics",
  memberUserId: `${DEMO_ACCOUNT_ID_PREFIX}user_bolt`,
  stripeUserId: "acct_demo_bolt",
  idPrefix: "dbolt_",
};

export const DEMO_BUSINESSES: readonly DemoBusiness[] = [TEAMFLOW_DEMO, BOLT_DEMO];

export const DEMO_MEMBER_EMAIL = "demo@foxhoundapp.com";

// Marks a browser as read-only demo. Carries no account id, so it can only ever resolve to a demo account.
export const DEMO_SESSION_COOKIE = "__Host-fh_demo";
export const DEMO_SESSION_COOKIE_VALUE = "1";

export const DEMO_ACTIVE_ACCOUNT_COOKIE = "__Host-fh_demo_account";

// The demo-reset cron's name, and the CronLock id both it and the demo enter action lock on.
export const DEMO_RESET_CRON_NAME = "demo-reset";

/**
 * The body of appShellMiddleware's 405, read back by app/root.tsx's ErrorBoundary. Here, not in session.ts, because
 * client components show it and session.ts imports the database.
 */
export const DEMO_READ_ONLY_MESSAGE =
  "Actions are disabled in this demo. Explore freely; nothing here can be changed.";

/** The seed creates a demo account's row this long before its `now`. */
export const DEMO_ACCOUNT_AGE_MS = 400 * 86_400_000;
