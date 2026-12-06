// The purge half of the stored renders (render-memo.server.ts), apart from it so the Worker entry, which calls it on every purge,
// does not load Prelum's renderer for it.
import type { Db } from "~/db";
import { renderMemo } from "~/db";

/** The row whose time is the last purge; it holds no render. */
export const RENDER_MEMO_PURGE_KEY = "~purged";

/** Called by the Renderer's purge: every row made before `now` stops being read. */
export async function markRenderMemoPurged(db: Db, now: number): Promise<void> {
  const createdAt = new Date(now);
  await db
    .insert(renderMemo)
    .values({ key: RENDER_MEMO_PURGE_KEY, value: "", createdAt })
    .onConflictDoUpdate({ target: renderMemo.key, set: { createdAt } });
}
