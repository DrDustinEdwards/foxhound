// The purge half of the stored renders (render-memo.server.ts), apart from it so the Worker entry, which calls it on every purge,
// does not load Prelum's renderer for it.
//
// A render is exactly as fresh as the edge copy it feeds. A row's key starts with the table's GENERATION, a counter kept in the
// `~gen` row (its `value` column). Every purge of the stored pages (a post edit, a media library change, a rename: all go
// through the Renderer's purgePages) adds one, so a row made under an earlier generation is never read. A render takes the
// generation BEFORE it starts and keys its row with it, so one that began before a write and finished after the purge lands
// under the old generation and is refused. The counter is in D1, so no clock decides it. A row also expires after the edge
// copy's own fresh day, which bounds a change the purge never sees (a restore, a hand-run migration).
import { sql } from "drizzle-orm";

import type { Db } from "~/db";
import { DAY_MS } from "~/lib/constants";

/** The row whose `value` is the generation; it holds no render. */
export const RENDER_MEMO_GENERATION_KEY = "~gen";
/** A row older than this is not read and is deleted when pruned: the edge copy's own fresh lifetime (publicPageHeaders, one day). */
export const RENDER_MEMO_FRESH_MS = DAY_MS;

/** Deletes the rows no read can reach: those of an earlier generation (with `stale`) and those past the fresh day. */
export async function pruneRenderMemo(db: Db, now: number, stale = false): Promise<void> {
  const current = sql`(SELECT value FROM render_memo WHERE key = ${RENDER_MEMO_GENERATION_KEY}) || ':%'`;
  await db.run(
    stale
      ? sql`DELETE FROM render_memo WHERE key != ${RENDER_MEMO_GENERATION_KEY} AND (key NOT LIKE ${current} OR created_at < ${now - RENDER_MEMO_FRESH_MS})`
      : sql`DELETE FROM render_memo WHERE key != ${RENDER_MEMO_GENERATION_KEY} AND created_at < ${now - RENDER_MEMO_FRESH_MS}`,
  );
}

/** Called by the Renderer's purge: every row made under an earlier generation stops being read, and is deleted. */
export async function purgeRenderMemo(db: Db, now: number): Promise<void> {
  await db.run(
    sql`INSERT INTO render_memo (key, value, created_at) VALUES (${RENDER_MEMO_GENERATION_KEY}, '1', ${now}) ON CONFLICT (key) DO UPDATE SET value = CAST(render_memo.value AS INTEGER) + 1, created_at = excluded.created_at`,
  );
  await pruneRenderMemo(db, now, true);
}
