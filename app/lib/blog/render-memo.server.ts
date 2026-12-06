// A render stored for the next cache miss. A public page is stored at the edge, but each data center keeps its own copy, so a
// page nobody has read there yet renders again, and rendering a post's Markdown is most of what a miss costs. The first render is
// stored in D1 and every later miss reads it. The key holds Prelum's RENDER_VERSION and a hash of the source, so an edit or an
// upgrade reads nothing stale; the one-hour age limit bounds what a renamed linked post, a picture's new size, a change to this
// site's own diagrams or media rules, or a write's edge purge (which does not reach this table) could leave behind.
import { RENDER_VERSION } from "@drdustinedwards/site-helpers/render/nomath";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { and, eq, gt, lt } from "drizzle-orm";

import type { Db } from "~/db";
import { renderMemo } from "~/db";

/** A stored render older than this is not read. */
export const RENDER_MEMO_MAX_AGE_MS = 60 * 60 * 1000;
/** Rows older than this are deleted. */
export const RENDER_MEMO_PRUNE_AFTER_MS = 24 * 60 * 60 * 1000;
/** One write in this many also prunes old rows. */
const PRUNE_ONE_IN = 200;

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function failed(step: "read" | "write", error: unknown): void {
  logEvent("render_memo_failed", { step, error: errorMessage(error) }, { level: "warn" });
}

/**
 * `render()`'s result for `source`, from the stored copy when there is one. The result is stored as JSON, so it holds only
 * what JSON keeps. A store that fails to read or write costs only the saved time: the page still renders.
 * @param scope names what is rendered, so two kinds of text with the same words do not share a row
 */
export async function memoRender<T>(
  db: Db,
  ctx: Pick<ExecutionContext, "waitUntil">,
  scope: string,
  source: string,
  render: () => Promise<T>,
  now: number = Date.now(),
): Promise<T> {
  const key = `${RENDER_VERSION}:${scope}:${await sha256Hex(source)}`;
  try {
    const [row] = await db
      .select({ value: renderMemo.value })
      .from(renderMemo)
      .where(
        and(
          eq(renderMemo.key, key),
          gt(renderMemo.createdAt, new Date(now - RENDER_MEMO_MAX_AGE_MS)),
        ),
      )
      .limit(1);
    if (row) {
      logEvent("render_memo", { scope: scope.split("/")[0], hit: true });
      return JSON.parse(row.value) as T;
    }
  } catch (error) {
    failed("read", error);
  }
  const started = Date.now();
  const result = await render();
  logEvent("render_memo", {
    scope: scope.split("/")[0],
    hit: false,
    renderMs: Date.now() - started,
  });
  ctx.waitUntil(
    (async () => {
      try {
        const createdAt = new Date(now);
        const value = JSON.stringify(result);
        await db
          .insert(renderMemo)
          .values({ key, value, createdAt })
          .onConflictDoUpdate({ target: renderMemo.key, set: { value, createdAt } });
        if (Math.random() * PRUNE_ONE_IN < 1) {
          await db
            .delete(renderMemo)
            .where(lt(renderMemo.createdAt, new Date(now - RENDER_MEMO_PRUNE_AFTER_MS)));
        }
      } catch (error) {
        failed("write", error);
      }
    })(),
  );
  return result;
}
