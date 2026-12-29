import { authContext } from "~/lib/auth/context";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";

/** The router context a signed-in merchant's loader or action reads: the worker's env (a function, when a
 *  test swaps it between calls) and the session's membership. `other` lists accounts the caller also holds,
 *  ahead of the active one, so a reader that takes the earliest membership fails instead of coincidentally
 *  agreeing. */
export function merchantContext(o: {
  accountId: string;
  accountName?: string;
  role?: string;
  isAdmin?: boolean;
  env?: Env | (() => Env);
  other?: { accountId: string; accountName: string }[];
  /** An admin's read-only view of this merchant. */
  viewingAs?: boolean;
}): never {
  const accountName = o.accountName ?? "Acme";
  const role = o.role ?? "owner";
  const membership = { memberId: "m_active", accountId: o.accountId, accountName, role };
  return {
    get(key: unknown) {
      if (key === cloudflareContext) {
        const env = typeof o.env === "function" ? o.env() : (o.env ?? ({} as Env));
        return { env, ctx: { waitUntil() {} } as unknown as ExecutionContext };
      }
      if (key === authContext) {
        return {
          userId: "user_1",
          userName: "Owner",
          email: "owner@acme.test",
          membership,
          memberships: [
            ...(o.other ?? []).map((a) => ({ memberId: `m_${a.accountId}`, role: "owner", ...a })),
            membership,
          ],
          activeAccountId: o.accountId,
          isAdmin: o.isAdmin ?? false,
          isDemo: false,
          demoSignedIn: false,
          ...(o.viewingAs ? { viewingAs: { adminEmail: "admin@foxhound.test" } } : {}),
        };
      }
      throw new Error("unexpected context key");
    },
  } as never;
}
