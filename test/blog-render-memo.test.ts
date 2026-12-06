import { describe, expect, it, vi } from "vitest";

import { renderMemo, type Db } from "~/db";
import {
  RENDER_MEMO_FRESH_MS,
  RENDER_MEMO_GENERATION_KEY,
  purgeRenderMemo,
} from "~/lib/blog/render-memo-purge.server";
import { memoRender } from "~/lib/blog/render-memo.server";

import { createInMemoryDb } from "./helpers/inmemory-db";

// The render a cache miss stores and the next miss reads: as fresh as the edge copy (a purge drops it, even a render that began
// before the purge), keyed by the deployed version, expiring with the edge copy's fresh day, and a store that fails still rendering.

/** An execution context that keeps what was handed to waitUntil, to settle before the next read. */
function context() {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: { waitUntil: (p: Promise<unknown>) => void pending.push(p) },
    settle: () => Promise.all(pending.splice(0)),
  };
}

const NOW = Date.UTC(2026, 11, 6, 12);
const keysOf = async (db: Db) =>
  (await db.select({ key: renderMemo.key }).from(renderMemo)).map((r) => r.key).sort();

describe("memoRender", () => {
  it("renders on a miss, stores the result, and reads it back on the next", async () => {
    const { db } = createInMemoryDb();
    const { ctx, settle } = context();
    const render = vi.fn(async () => ({ html: "<p>hi</p>", toc: [], version: "v" }));

    const first = await memoRender(db, ctx, "blog/a", "Hello", "d1", render, NOW);
    await settle();
    const second = await memoRender(db, ctx, "blog/a", "Hello", "d1", render, NOW + 1000);

    expect(first).toEqual({ html: "<p>hi</p>", toc: [], version: "v" });
    expect(second).toEqual(first);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("renders again when the source, the scope or the deployed version changes", async () => {
    const { db } = createInMemoryDb();
    const { ctx, settle } = context();
    const render = vi.fn(async () => "x");

    await memoRender(db, ctx, "blog/a", "Hello", "d1", render, NOW);
    await settle();
    await memoRender(db, ctx, "blog/a", "Hello, edited", "d1", render, NOW);
    await memoRender(db, ctx, "blog/b", "Hello", "d1", render, NOW);
    await memoRender(db, ctx, "blog/a", "Hello", "d2", render, NOW);

    expect(render).toHaveBeenCalledTimes(4);
  });

  it("stops reading a render once the pages are purged, and reads the one made after", async () => {
    const { db } = createInMemoryDb();
    const { ctx, settle } = context();
    const render = vi.fn(async () => "x");

    await memoRender(db, ctx, "blog/a", "Hello", "d1", render, NOW);
    await settle();
    await purgeRenderMemo(db, NOW + 500);
    await memoRender(db, ctx, "blog/a", "Hello", "d1", render, NOW + 1000);
    await settle();
    await memoRender(db, ctx, "blog/a", "Hello", "d1", render, NOW + 2000);

    // One render for the miss, one after the purge, none for the read of that one.
    expect(render).toHaveBeenCalledTimes(2);
  });

  it("refuses a render that began before the purge and finished after it", async () => {
    const { db } = createInMemoryDb();
    const { ctx, settle } = context();
    // The render reads the generation, then a write purges while it renders, then its row is written.
    const render = vi.fn(async () => {
      await purgeRenderMemo(db, NOW + 100);
      return "stale";
    });

    await memoRender(db, ctx, "blog/a", "Hello", "d1", render, NOW);
    await settle();
    const fresh = vi.fn(async () => "fresh");
    const html = await memoRender(db, ctx, "blog/a", "Hello", "d1", fresh, NOW + 200);

    expect(html).toBe("fresh");
    expect(fresh).toHaveBeenCalledTimes(1);
  });

  it("deletes the rows of an earlier generation on a purge and keeps the counter", async () => {
    const { db } = createInMemoryDb();
    const { ctx, settle } = context();
    await memoRender(db, ctx, "blog/a", "Hello", "d1", async () => "x", NOW);
    await settle();
    await purgeRenderMemo(db, NOW + 1);
    expect(await keysOf(db)).toEqual([RENDER_MEMO_GENERATION_KEY]);
    await purgeRenderMemo(db, NOW + 2);
    const [row] = await db.select().from(renderMemo);
    expect(row?.value).toBe("2");
  });

  it("does not read a row older than the edge copy's fresh day, and renders it again", async () => {
    const { db } = createInMemoryDb();
    const { ctx, settle } = context();
    const render = vi.fn(async () => "x");
    await memoRender(db, ctx, "blog/a", "Hello", "d1", render, NOW);
    await settle();
    vi.spyOn(Math, "random").mockReturnValue(0);

    await memoRender(db, ctx, "blog/a", "Hello", "d1", render, NOW + RENDER_MEMO_FRESH_MS + 1);
    await settle();
    vi.restoreAllMocks();

    expect(render).toHaveBeenCalledTimes(2);
  });

  it("still renders when the store cannot be read or written", async () => {
    const { ctx, settle } = context();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const down = () => {
      throw new Error("D1 is down");
    };
    const broken = { all: down, insert: down, run: down } as unknown as Db;

    const html = await memoRender(
      broken,
      ctx,
      "blog/a",
      "Hello",
      "d1",
      async () => "<p>hi</p>",
      NOW,
    );
    await settle();
    vi.restoreAllMocks();

    expect(html).toBe("<p>hi</p>");
  });
});
