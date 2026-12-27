// The OAuth `state` payload for the Stripe App install (/connect) and the audit's Connect grant, and the one place
// that decides whether a callback's state is trustworthy. The mint record is the flow's state cookie (state-cookie.ts:
// __Host-, HttpOnly, Secure, SameSite=Lax, 600s), set server-side at flow start and never readable or writable by a
// client.

export const CONNECT_ACTION = "connect";
/**
 * The ANONYMOUS AUDIT flow, minted in the same shape as the install's so both callbacks ask the same
 * question: the audit callback refuses anything that is not "audit", and /stripe-app/installed
 * trusts only "connect" (anything else waits for the person to confirm it there), so an audit state
 * never records an ask to link an install.
 */
export const AUDIT_ACTION = "audit";

const CONNECT_ACTIONS = [CONNECT_ACTION, AUDIT_ACTION] as const;
export type ConnectAction = (typeof CONNECT_ACTIONS)[number];

export interface ConnectState {
  nonce: string;
  action: ConnectAction;
  /** The signed-in user who started a merchant flow; null for the anonymous
   *  audit, which has no user. */
  userId: string | null;
  /** The Foxhound account an install was started for, so a switch of account in another tab cannot redirect it. */
  accountId: string | null;
  /** Started from the app in the Stripe Dashboard, so the way back there is offered. */
  fromStripe: boolean;
}

function isConnectAction(value: unknown): value is ConnectAction {
  return typeof value === "string" && (CONNECT_ACTIONS as readonly string[]).includes(value);
}

/**
 * A fresh state payload for one OAuth flow. The caller puts the returned string in BOTH the `state`
 * query parameter and the state cookie.
 */
export function buildConnectState(
  action: ConnectAction,
  userId: string | null = null,
  start: { accountId?: string | null; fromStripe?: boolean } = {},
): string {
  return JSON.stringify({
    nonce: crypto.randomUUID(),
    action,
    uid: userId ?? undefined,
    acct: start.accountId ?? undefined,
    dash: start.fromStripe || undefined,
  });
}

/**
 * Parse a state payload, STRICTLY. Null means refuse. It never falls back to treating the raw
 * string as a nonce, and it never defaults a missing action, because both of those are ways an
 * unmarked state ends up running the add-account or the attach branch by accident rather than by
 * intent.
 */
export function parseConnectState(raw: string): ConnectState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const { nonce, action, uid, acct, dash } = parsed as Record<string, unknown>;
  if (typeof nonce !== "string" || nonce.length === 0) return null;
  if (!isConnectAction(action)) return null;
  if (uid !== undefined && (typeof uid !== "string" || uid.length === 0)) return null;
  if (acct !== undefined && (typeof acct !== "string" || acct.length === 0)) return null;
  return {
    nonce,
    action,
    userId: uid ?? null,
    accountId: acct ?? null,
    fromStripe: dash === true,
  };
}

/**
 * The callback's whole trust decision, in one function so it cannot be done differently in two
 * places. Returns the state ONLY when: both sides are present, they are byte-identical (so this
 * state was minted by us, in this browser, within the cookie's TTL), and the payload parses to a
 * known action.
 */
export function verifyConnectState(
  stateParam: string | null,
  cookieState: string | null,
): ConnectState | null {
  if (!stateParam || !cookieState) return null;
  if (stateParam !== cookieState) return null;
  return parseConnectState(stateParam);
}
