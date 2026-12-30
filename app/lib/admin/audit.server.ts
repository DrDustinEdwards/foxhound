// Operator audit trail (admin_audit_log: global, permanent retention). Every admin action that changes runtime behavior writes one row.

import { sql, type SQL } from "drizzle-orm";

import type { Db } from "~/db";
import { adminAuditLog } from "~/db";

export interface LogAdminActionInput {
  actorEmail: string;
  action: string;
  targetUserId?: string | null;
  targetEmail?: string | null;
  metadata?: Record<string, unknown> | null;
}

export function buildAdminAuditLogInsert(db: Db, input: LogAdminActionInput, when?: SQL) {
  const id = crypto.randomUUID();
  const row = {
    id,
    actorEmail: input.actorEmail,
    action: input.action,
    targetUserId: input.targetUserId ?? null,
    targetEmail: input.targetEmail ?? null,
    metadata: input.metadata ?? null,
    createdAt: new Date(),
  };
  return {
    id,
    // With `when`, the row is written only while that holds, so a write that changes nothing in the same batch leaves
    // no record of a change. The select names every column in the table's order.
    statement: when
      ? db.insert(adminAuditLog).select(
          sql`select ${id}, ${row.actorEmail}, ${row.action}, ${row.targetUserId}, ${row.targetEmail},
            ${row.metadata === null ? null : JSON.stringify(row.metadata)}, ${row.createdAt.getTime()}
            where ${when}`,
        )
      : db.insert(adminAuditLog).values(row),
  };
}

/** Inserts the audit row and returns its id, which an adjustment line item references. */
export async function logAdminAction(db: Db, input: LogAdminActionInput): Promise<string> {
  const { id, statement } = buildAdminAuditLogInsert(db, input);
  await statement;
  return id;
}
