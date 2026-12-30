// Two distinct role axes (kept separate on purpose; see docs/auth/README.md):
//
//   Platform role  - admin vs merchant. Derived from ADMIN_EMAIL and CO_OWNER_EMAILS,
//                    NOT stored per account. Governs /admin/* access.
//   Account role   - owner vs member, stored on account_members.role. Governs
//                    team permissions within a single merchant account.

import { DAY_MS } from "~/lib/constants";

export const MEMBER_ROLE = {
  OWNER: "owner",
  MEMBER: "member",
} as const;

/** False for a missing membership. */
export function isOwner(m: { role: string } | null | undefined): m is { role: "owner" } {
  return m?.role === MEMBER_ROLE.OWNER;
}

export const MEMBER_STATUS = {
  ACTIVE: "active",
  PENDING: "pending",
} as const;

/** The account a form was drawn for: accountPost refuses the post when the sign-in now acts as another account. */
export const FORM_ACCOUNT_FIELD = "formAccountId";

/** Team invites expire after 7 days. */
export const INVITE_TTL_MS = 7 * DAY_MS;
