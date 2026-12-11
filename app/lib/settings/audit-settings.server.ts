import { eq } from "drizzle-orm";

import { accounts } from "~/db";
import type { Db } from "~/db";

import { readAuditSettings, type LookbackOption } from "./audit-settings";

/** The audit settings for one account, through readAuditSettings so NULL resolves one way. */
export async function readAccountAuditSettings(
  db: Db,
  accountId: string,
): Promise<{ lookbackDays: LookbackOption; autoRun: boolean }> {
  const [row] = await db
    .select({
      auditLookbackDays: accounts.auditLookbackDays,
      auditAutoRun: accounts.auditAutoRun,
    })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);

  return readAuditSettings(row ?? { auditLookbackDays: null, auditAutoRun: null });
}
