import { readForm } from "@dustinedwards/site-runtime/body";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { createContext, data, type RouterContextProvider } from "react-router";

import { getDb } from "~/db";
import { BODY_MAX_BYTES } from "~/lib/http/body";
import type { Membership } from "./account";
import { FORM_ACCOUNT_FIELD } from "./roles";

// Populated by the app-shell server middleware once the caller is proven to
// have a session AND a resolved account. Loaders/actions under the app shell
// read this instead of re-querying the session and membership.
export interface AuthContext {
  userId: string;
  userName: string;
  email: string;
  membership: Membership;
  /**
   * Every account this caller actively belongs to, earliest first, with the
   * resolved one among them. In the demo these are the demo businesses' only,
   * so the switcher never offers a demo visitor a real account.
   */
  memberships: Membership[];
  /**
   * The account this request acts as, always equal to `membership.accountId`.
   */
  activeAccountId: string;
  isAdmin: boolean;
  /**
   * True when this is a read-only demo view (the app-shell middleware injected
   * the demo account). Never an admin. Loaders may use it to hide write
   * affordances; the hard read-only guarantee is the middleware's method gate,
   * not any single loader.
   */
  isDemo: boolean;
  /**
   * True when isDemo is true AND the caller also has a real, valid session
   * (they are signed in but currently viewing the demo instead of their own
   * account). Always false when isDemo is false.
   */
  demoSignedIn: boolean;
  viewingAs?: { adminEmail: string };
}

export const authContext = createContext<AuthContext>();

/** What every loader and action under the app shell starts from: the bindings, the caller, the database and the account the request acts as. */
export function accountScope(context: Readonly<RouterContextProvider>) {
  const { env } = context.get(cloudflareContext);
  const auth = context.get(authContext);
  return { env, auth, db: getDb(env), accountId: auth.membership.accountId };
}

const OTHER_ACCOUNT_MESSAGE =
  "You switched to another account since this page was opened, so nothing was changed. Reload the page and try again.";

/** accountScope for an action, with the posted form and its `intentField` ("" when absent). A form drawn for another
 *  account (a tab left open across a switch) is refused before anything is read or written. */
export async function accountPost(
  context: Readonly<RouterContextProvider>,
  request: Request,
  intentField = "intent",
) {
  const form = await readForm(request, BODY_MAX_BYTES);
  const scope = accountScope(context);
  const drawnFor = form.get(FORM_ACCOUNT_FIELD);
  if (drawnFor !== null && drawnFor !== scope.accountId) {
    throw data(OTHER_ACCOUNT_MESSAGE, { status: 409 });
  }
  return { ...scope, form, intent: String(form.get(intentField) ?? "") };
}
