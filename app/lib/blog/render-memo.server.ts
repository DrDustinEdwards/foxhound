// A render stored in D1 for later cache misses: each data center keeps its own edge copy, and rendering a post's
// Markdown is most of what a miss costs.
//
// As fresh as the edge copy (generation and expiry: render-memo-purge.server.ts). The key holds Prelum's
// RENDER_VERSION, the deployed Worker version (this site's diagram and media rules) and a hash of the Markdown.
import { RENDER_VERSION } from "@drdustinedwards/site-helpers/render/nomath";
import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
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

function failed(step: "read" | "write", error: unknown): void {
  logEvent("render_memo_failed", { step, error: errorMessage(error) }, { level: "warn" });
}

/**
 * `render()`'s result for `source`, stored as JSON, so it may hold only what JSON keeps. A failed read or write only
 * costs the saved time.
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
  // No generation means the read failed: a row written now could not be told from an old one.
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
          if (Math.random() * PRUNE_ONE_IN < 1) await pruneRenderMemo(db, now);
        } catch (error) {
          failed("write", error);
        }
      })(),
    );
  }
  return result;
}
