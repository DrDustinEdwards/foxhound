import { DEMO_ACCOUNT_ID_PREFIX } from "~/lib/constants";

// The demo businesses.
//
// `idPrefix` starts every seeded row's id for that business, so the two
// businesses' rows never share a primary key.
export interface DemoBusiness {
  accountId: string;
  name: string;
  /**
   * Soft user id for the seeded member row (no Better Auth user backs it; the
   * demo view mode injects a synthetic membership, it never signs in).
   */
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

// Both demo businesses share the one sample member address.
export const DEMO_MEMBER_EMAIL = "demo@foxhoundapp.com";

// Cookie that marks a browser as being in read-only demo mode. Carries NO
// account id, so on its own it can only ever resolve to a demo account, never a
// real one.
export const DEMO_SESSION_COOKIE = "__Host-fh_demo";
export const DEMO_SESSION_COOKIE_VALUE = "1";

export const DEMO_ACTIVE_ACCOUNT_COOKIE = "__Host-fh_demo_account";

// The name registered in the cron registry for the daily demo-reset job, and
// the CronLock DO id both that cron and the demo enter action lock on. Shared
// so the two callers can never drift apart and silently stop excluding each
// other.
export const DEMO_RESET_CRON_NAME = "demo-reset";

/**
 * What a demo visitor sees when a click would have mutated something: the body of appShellMiddleware's 405, which
 * app/root.tsx's ErrorBoundary reads back. It lives here, not in session.ts, because client components show it and
 * session.ts imports the database.
 */
export const DEMO_READ_ONLY_MESSAGE =
  "Actions are disabled in this demo. Explore freely; nothing here can be changed.";

/** How old the seed makes a demo account: its row is created this long before the seed's `now`. */
export const DEMO_ACCOUNT_AGE_MS = 400 * 86_400_000;
