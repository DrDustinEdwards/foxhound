import {
  AUDIT_OAUTH_STATE_COOKIE,
  AUDIT_TOKEN_COOKIE,
  AUDIT_TOKEN_TTL_SECONDS,
  STRIPE_OAUTH_STATE_COOKIE,
  STRIPE_OAUTH_STATE_TTL_SECONDS,
} from "~/lib/stripe/constants";
import { cookiePairs, hostCookie, readCookie } from "@dustinedwards/site-runtime/headers";
import { bare, setHostCookie } from "~/lib/http/cookies";
import { decryptToken, encryptToken } from "~/lib/stripe/encryption";

export function setOAuthStateCookie(
  state: string,
  name: string = STRIPE_OAUTH_STATE_COOKIE,
): string {
  return setHostCookie(name, encodeURIComponent(state), STRIPE_OAUTH_STATE_TTL_SECONDS);
}

export function clearOAuthStateCookie(name: string = STRIPE_OAUTH_STATE_COOKIE): string {
  return setHostCookie(name, "", 0);
}

/** __Host- only: a sibling subdomain could set a __Secure- one, and this state proves this browser started the flow. */
export function readOAuthStateCookie(
  request: Request,
  name: string = STRIPE_OAUTH_STATE_COOKIE,
): string | null {
  const raw = cookiePairs(request).find(([key]) => key === name)?.[1];
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function setAuditStateCookie(state: string): string {
  return setOAuthStateCookie(state, AUDIT_OAUTH_STATE_COOKIE);
}

export function clearAuditStateCookie(): string {
  return clearOAuthStateCookie(AUDIT_OAUTH_STATE_COOKIE);
}

export function readAuditStateCookie(request: Request): string | null {
  return readOAuthStateCookie(request, AUDIT_OAUTH_STATE_COOKIE);
}

/** The audit's token and the account that granted it travel only together. */
export interface AuditGrant {
  accessToken: string;
  stripeAccountId: string;
  /** Ms, read back from the seal. */
  issuedAt: number;
}

const AUDIT_GRANT_PURPOSE = "audit-grant";

/** Clock skew allowed between machines for an issue time in the future. */
const AUDIT_GRANT_CLOCK_SKEW_MS = 60_000;

/**
 * THE ACCOUNT ID IS SEALED IN WITH THE TOKEN. Taken from the URL, a visitor who authorized another Stripe account
 * could put their own id there and file the other account's numbers into their own history.
 */
export async function setAuditGrantCookie(
  env: Env,
  grant: Omit<AuditGrant, "issuedAt">,
  issuedAtMs: number = Date.now(),
): Promise<string> {
  const sealed = await encryptToken(
    env,
    JSON.stringify({
      p: AUDIT_GRANT_PURPOSE,
      t: grant.accessToken,
      a: grant.stripeAccountId,
      iat: issuedAtMs,
    }),
  );
  return hostCookie(bare(AUDIT_TOKEN_COOKIE), sealed, {
    maxAge: AUDIT_TOKEN_TTL_SECONDS,
    path: "/audit",
  });
}

/** Null when missing, forged, the wrong shape or expired. The decrypt error is never logged: its value is a
 *  credential. */
export async function readAuditGrantCookie(
  env: Env,
  request: Request,
  nowMs: number = Date.now(),
): Promise<AuditGrant | null> {
  const raw = readCookie(request, bare(AUDIT_TOKEN_COOKIE));
  if (!raw) return null;
  let opened: unknown;
  try {
    opened = JSON.parse(await decryptToken(env, raw));
  } catch {
    return null;
  }
  if (!opened || typeof opened !== "object") return null;
  const { p, t, a, iat } = opened as { p?: unknown; t?: unknown; a?: unknown; iat?: unknown };
  if (p !== AUDIT_GRANT_PURPOSE) return null;
  if (typeof t !== "string" || !t || typeof a !== "string" || !a) return null;
  // THE FIVE MINUTES ARE THE SERVER'S TOO: a value copied out of the browser ignores Max-Age.
  if (typeof iat !== "number" || !Number.isFinite(iat)) return null;
  const ageMs = nowMs - iat;
  if (ageMs > AUDIT_TOKEN_TTL_SECONDS * 1000 || ageMs < -AUDIT_GRANT_CLOCK_SKEW_MS) return null;
  return { accessToken: t, stripeAccountId: a, issuedAt: iat };
}
