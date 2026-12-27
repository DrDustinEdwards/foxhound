// The purge half of render-memo.server.ts, apart so the Worker entry does not load Prelum's renderer.
//
// A row's key starts with the table's generation (the `~gen` row's value), and every purge of the stored pages adds
// one, so a row from an earlier generation is never read. A render takes the generation BEFORE it starts, so one that
// overlaps a write lands under the old generation. The counter is in D1, so no clock decides it. Rows also expire
// with the edge copy's fresh day, which bounds changes a purge never sees (a restore, a hand-run migration).
import { sql } from "drizzle-orm";

import type { Db } from "~/db";
import { DAY_MS } from "~/lib/constants";

/** The row whose `value` is the generation; it holds no render. */
export const RENDER_MEMO_GENERATION_KEY = "~gen";
/** The edge copy's own fresh lifetime (publicPageHeaders, one day). */
export const RENDER_MEMO_FRESH_MS = DAY_MS;

/** Deletes rows past the fresh day and, with `stale`, rows of earlier generations. */
export async function pruneRenderMemo(db: Db, now: number, stale = false): Promise<void> {
  const current = sql`(SELECT value FROM render_memo WHERE key = ${RENDER_MEMO_GENERATION_KEY}) || ':%'`;
  await db.run(
    stale
      ? sql`DELETE FROM render_memo WHERE key != ${RENDER_MEMO_GENERATION_KEY} AND (key NOT LIKE ${current} OR created_at < ${now - RENDER_MEMO_FRESH_MS})`
      : sql`DELETE FROM render_memo WHERE key != ${RENDER_MEMO_GENERATION_KEY} AND created_at < ${now - RENDER_MEMO_FRESH_MS}`,
  );
}

/** Called by the Renderer's purge. */
export async function purgeRenderMemo(db: Db, now: number): Promise<void> {
  await db.run(
    sql`INSERT INTO render_memo (key, value, created_at) VALUES (${RENDER_MEMO_GENERATION_KEY}, '1', ${now}) ON CONFLICT (key) DO UPDATE SET value = CAST(render_memo.value AS INTEGER) + 1, created_at = excluded.created_at`,
  );
  await pruneRenderMemo(db, now, true);
}
