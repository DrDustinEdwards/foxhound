// The admin Users page's display helpers (not a .server module: the page
// renders them).

import type { UserMembership } from "~/lib/admin/users.server";

export function membershipWord(m: UserMembership): string {
  if (m.status === "active") return m.role;
  return m.inviteExpired ? "invite expired" : "invited";
}
