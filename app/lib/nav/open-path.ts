import { safeNextPath } from "@dustinedwards/site-runtime/sign-in-form";

// A person can hold several accounts, and an outside link (the Stripe app's) is about one of them. /open goes
// straight on when the session is on that account, else offers the switch.

const OPEN_PATH = "/open";

/** `to` is a path on this site. */
export function openPath(accountId: string, to: string): string {
  return `${OPEN_PATH}?${new URLSearchParams({ account: accountId, to })}`;
}

/** Never another origin: the sign-in pages' check refuses anything a browser could read as another site. */
export const safeOpenTarget = (to: string | null): string =>
  safeNextPath(to ?? "", { fallback: "/console" });
