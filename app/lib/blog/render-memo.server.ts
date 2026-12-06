// A render stored for the next cache miss. A public page is stored at the edge, but each data center keeps its own copy, so a
// page nobody has read there yet renders again, and rendering a post's Markdown is most of what a miss costs. The first render is
// stored in D1 and every later miss reads it.
//
// It is exactly as fresh as the edge copy: the Renderer's purge (workers/app.ts) adds one to the table's generation (see
// render-memo-purge.server.ts), so any write that drops the stored pages (a post edit, a media library change, a rename) drops
// these renders too, and a row expires with the edge copy's fresh day. The key holds Prelum's RENDER_VERSION, the Worker's
// deployed version (this site's diagram and media rules) and a hash of the post's Markdown.
import { RENDER_VERSION } from "@drdustinedwards/site-helpers/render/nomath";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { sql } from "drizzle-orm";

import type { Db } from "~/db";
import { renderMemo } from "~/db";

import {
  RENDER_MEMO_FRESH_MS,
  RENDER_MEMO_GENERATION_KEY,
  pruneRenderMemo,
} from "./render-memo-purge.server";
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
 * @param version the deployed Worker's version id (`env.CF_VERSION_METADATA.id`): a deploy may change this site's render code
 * @param now the time the render starts at (a test passes its own); a row is stamped with it and expires a fresh day after it
 */
export async function memoRender<T>(
  db: Db,
  ctx: Pick<ExecutionContext, "waitUntil">,
  scope: string,
  source: string,
  version: string,
  render: () => Promise<T>,
  now: number = Date.now(),
): Promise<T> {
  const suffix = `${RENDER_VERSION}:${version}:${scope}:${await sha256Hex(source)}`;
  const kind = scope.split("/")[0];
  let generation: string | null = null;
  const readStarted = Date.now();
  try {
    const generationSql = sql`COALESCE((SELECT value FROM render_memo WHERE key = ${RENDER_MEMO_GENERATION_KEY}), '0')`;
    const [row] = await db.all<{ generation: string; value: string | null }>(
      sql`SELECT ${generationSql} AS generation, (SELECT value FROM render_memo WHERE key = ${generationSql} || ':' || ${suffix} AND created_at >= ${now - RENDER_MEMO_FRESH_MS}) AS value`,
    );
    generation = row?.generation ?? "0";
    if (row?.value != null) {
      logEvent("render_memo", { scope: kind, hit: true, readMs: Date.now() - readStarted });
      return JSON.parse(row.value) as T;
    }
  } catch (error) {
    failed("read", error);
  }
  const started = Date.now();
  const result = await render();
  logEvent("render_memo", {
    scope: kind,
    hit: false,
    readMs: started - readStarted,
    renderMs: Date.now() - started,
  });
  // No generation means the read failed: a row written now could not be told from an old one, so none is written.
  if (generation !== null) {
    const stamped = generation;
    ctx.waitUntil(
      (async () => {
        try {
          const key = `${stamped}:${suffix}`;
          const createdAt = new Date(now);
          const value = JSON.stringify(result);
          await db
            .insert(renderMemo)
            .values({ key, value, createdAt })
            .onConflictDoUpdate({ target: renderMemo.key, set: { value, createdAt } });
          if (Math.random() * PRUNE_ONE_IN < 1) await pruneRenderMemo(db, Date.now());
        } catch (error) {
          failed("write", error);
        }
      })(),
    );
  }
  return result;
}
