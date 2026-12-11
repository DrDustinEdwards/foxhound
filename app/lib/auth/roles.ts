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

export const MEMBER_STATUS = {
  ACTIVE: "active",
  PENDING: "pending",
} as const;

/** Team invites expire after 7 days. */
export const INVITE_TTL_MS = 7 * DAY_MS;
