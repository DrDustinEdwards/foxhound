// The OAuth `state` for the Stripe App install and the audit's Connect grant, and the one place a callback's state is
// judged. The mint record is the flow's __Host- state cookie (state-cookie.ts), which no client can read or write.

export const CONNECT_ACTION = "connect";
/** The audit callback refuses anything but "audit", and /stripe-app/installed trusts only "connect", so an audit
 *  state never records an ask to link an install. */
export const AUDIT_ACTION = "audit";

const CONNECT_ACTIONS = [CONNECT_ACTION, AUDIT_ACTION] as const;
export type ConnectAction = (typeof CONNECT_ACTIONS)[number];

export interface ConnectState {
  nonce: string;
  action: ConnectAction;
  /** Null for the anonymous audit, which has no user. */
  userId: string | null;
  /** The Foxhound account an install was started for, so a switch of account in another tab cannot redirect it. */
  accountId: string | null;
  /** Started from the app in the Stripe Dashboard, so the way back there is offered. */
  fromStripe: boolean;
}

function isConnectAction(value: unknown): value is ConnectAction {
  return typeof value === "string" && (CONNECT_ACTIONS as readonly string[]).includes(value);
}

/** The caller puts the result in BOTH the `state` query parameter and the state cookie. */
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
 * STRICT: null means refuse. Never treat the raw string as a nonce or default a missing action: either lets an
 * unmarked state run the add-account or attach branch.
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

/** The callback's whole trust decision: both sides present and byte-identical (minted by us, in this browser, within
 *  the cookie's TTL), and parsing to a known action. */
export function verifyConnectState(
  stateParam: string | null,
  cookieState: string | null,
): ConnectState | null {
  if (!stateParam || !cookieState) return null;
  if (stateParam !== cookieState) return null;
  return parseConnectState(stateParam);
}
