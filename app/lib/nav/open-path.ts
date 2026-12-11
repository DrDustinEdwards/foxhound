// A LINK INTO ONE ACCOUNT. A person can hold more than one Foxhound account (a live one and a test one, most
// often), and a link from outside the site, such as the Stripe app's, is about one of them. /open is where such a
// link lands: it goes straight on when that account is the one the session is on, and otherwise offers the switch.

const OPEN_PATH = "/open";

/** The /open address for a page of this account. `to` is a path on this site. */
export function openPath(accountId: string, to: string): string {
  return `${OPEN_PATH}?${new URLSearchParams({ account: accountId, to })}`;
}

/** `to` when it is a path on this site, else the console: never another origin. It is read the way a browser reads
 *  a Location, which drops tabs and newlines, so "/\t/other.example" is seen as the other site it would open. */
export function safeOpenTarget(to: string | null): string {
  const here = "https://foxhound.invalid";
  const url = to?.startsWith("/") && URL.canParse(to, here) ? new URL(to, here) : null;
  return url?.origin === here ? `${url.pathname}${url.search}${url.hash}` : "/console";
}
