import { and, eq, gt, isNull, notExists, or, sql, type SQL } from "drizzle-orm";

import { emailSends, type Db } from "~/db";
import { HOUR_MS } from "~/lib/constants";

/** How long a refused notice send waits before it is tried again. */
export const REFUSED_NOTICE_BACKOFF_MS = HOUR_MS;

/** No send holds this idempotency key: none sent or in flight, and none refused inside the back-off. */
export function noticeUnsent(db: Db, idempotencyKey: SQL, now: Date): SQL {
  return notExists(
    db
      .select({ one: sql`1` })
      .from(emailSends)
      .where(
        and(
          eq(emailSends.idempotencyKey, idempotencyKey),
          or(
            isNull(emailSends.error),
            gt(emailSends.createdAt, new Date(now.getTime() - REFUSED_NOTICE_BACKOFF_MS)),
          ),
        ),
      ),
  );
}
