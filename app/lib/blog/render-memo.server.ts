// A render stored for the next cache miss. A public page is stored at the edge, but each data center keeps its own copy, so a
// page nobody has read there yet renders again, and rendering a post's Markdown is most of what a miss costs. The first render is
// stored in D1 and every later miss reads it.
//
// It is exactly as fresh as the edge copy: the Renderer's purge (workers/app.ts) calls markRenderMemoPurged, so any write that
// drops the stored pages (a post edit, a media library change, a rename) drops these renders too. The key holds Prelum's
// RENDER_VERSION, the Worker's deployed version (this site's diagram and media rules) and a hash of the post's Markdown.
import { RENDER_VERSION } from "@drdustinedwards/site-helpers/render/nomath";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { sql } from "drizzle-orm";

import type { Db } from "~/db";
import { renderMemo } from "~/db";

import { RENDER_MEMO_PURGE_KEY } from "./render-memo-purge.server";

/** Rows older than this are deleted. This only keeps the table small: a row's freshness is the purge mark, not its age. */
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
 * what JSON keeps. A store that fails to read or write costs only the saved time: the page still renders. A row is stamped
 * with when its render began, so a render that started before a write and finished after the purge is never read.
 * @param scope names what is rendered, so two kinds of text with the same words do not share a row
 * @param version the deployed Worker's version id (`env.CF_VERSION_METADATA.id`): a deploy may change this site's render code
 */
export async function memoRender<T>(
  db: Db,
  ctx: Pick<ExecutionContext, "waitUntil">,
  scope: string,
  source: string,
  version: string,
  render: () => Promise<T>,
  started: number = Date.now(),
): Promise<T> {
  const key = `${RENDER_VERSION}:${version}:${scope}:${await sha256Hex(source)}`;
  const kind = scope.split("/")[0];
  try {
    const [row] = await db
      .select({ value: renderMemo.value })
      .from(renderMemo)
      .where(
        sql`${renderMemo.key} = ${key} AND ${renderMemo.createdAt} >= COALESCE((SELECT created_at FROM render_memo WHERE key = ${RENDER_MEMO_PURGE_KEY}), 0)`,
      )
      .limit(1);
    if (row) {
      logEvent("render_memo", { scope: kind, hit: true });
      return JSON.parse(row.value) as T;
    }
  } catch (error) {
    failed("read", error);
  }
  const result = await render();
  logEvent("render_memo", { scope: kind, hit: false, renderMs: Date.now() - started });
  ctx.waitUntil(
    (async () => {
      try {
        const createdAt = new Date(started);
        const value = JSON.stringify(result);
        await db
          .insert(renderMemo)
          .values({ key, value, createdAt })
          .onConflictDoUpdate({ target: renderMemo.key, set: { value, createdAt } });
        if (Math.random() * PRUNE_ONE_IN < 1) {
          await db
            .delete(renderMemo)
            .where(
              sql`${renderMemo.key} != ${RENDER_MEMO_PURGE_KEY} AND ${renderMemo.createdAt} < ${Date.now() - RENDER_MEMO_PRUNE_AFTER_MS}`,
            );
        }
      } catch (error) {
        failed("write", error);
      }
    })(),
  );
  return result;
}
