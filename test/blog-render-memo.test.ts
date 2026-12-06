import { describe, expect, it, vi } from "vitest";

import { renderMemo, type Db } from "~/db";
import { markRenderMemoPurged } from "~/lib/blog/render-memo-purge.server";
import { RENDER_MEMO_PRUNE_AFTER_MS, memoRender } from "~/lib/blog/render-memo.server";

import { createInMemoryDb } from "./helpers/inmemory-db";

// The render a cache miss stores and the next miss reads: as fresh as the edge copy (a purge drops it, even a render that began
// before the purge), keyed by the deployed version, and a store that fails still rendering.

/** An execution context that keeps what was handed to waitUntil, to settle before the next read. */
function context() {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: { waitUntil: (p: Promise<unknown>) => void pending.push(p) },
    settle: () => Promise.all(pending.splice(0)),
  };
}

const NOW = Date.UTC(2026, 11, 6, 12);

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

  it("stops reading a render once the pages are purged, however old or new it is", async () => {
    const { db } = createInMemoryDb();
    const { ctx, settle } = context();
    const render = vi.fn(async () => "x");

    await memoRender(db, ctx, "blog/a", "Hello", "d1", render, NOW);
    await settle();
    await markRenderMemoPurged(db, NOW + 500);
    await memoRender(db, ctx, "blog/a", "Hello", "d1", render, NOW + 1000);
    await settle();
    await memoRender(db, ctx, "blog/a", "Hello", "d1", render, NOW + 2000);

    // One render for the miss, one after the purge, none for the read of that one.
    expect(render).toHaveBeenCalledTimes(2);
  });

  it("refuses a render that began before the purge and finished after it", async () => {
    const { db } = createInMemoryDb();
    const { ctx, settle } = context();
    const render = vi.fn(async () => "x");

    // Began at NOW, before the write; the purge came at NOW + 100 and the render's row was written after it.
    await memoRender(db, ctx, "blog/a", "Hello", "d1", render, NOW);
    await markRenderMemoPurged(db, NOW + 100);
    await settle();
    await memoRender(db, ctx, "blog/a", "Hello", "d1", render, NOW + 200);

    expect(render).toHaveBeenCalledTimes(2);
  });

  it("prunes rows older than a day when a write prunes, and never the purge mark", async () => {
    const { db } = createInMemoryDb();
    const { ctx, settle } = context();
    await markRenderMemoPurged(db, NOW - 3 * RENDER_MEMO_PRUNE_AFTER_MS);
    await db.insert(renderMemo).values({ key: "old", value: "1", createdAt: new Date(NOW) });
    vi.spyOn(Math, "random").mockReturnValue(0);
    vi.spyOn(Date, "now").mockReturnValue(NOW + RENDER_MEMO_PRUNE_AFTER_MS + 1);

    await memoRender(
      db,
      ctx,
      "blog/a",
      "Hello",
      "d1",
      async () => "x",
      NOW + RENDER_MEMO_PRUNE_AFTER_MS,
    );
    await settle();
    vi.restoreAllMocks();

    const keys = (await db.select({ key: renderMemo.key }).from(renderMemo)).map((r) => r.key);
    expect(keys).not.toContain("old");
    expect(keys).toContain("~purged");
    expect(keys).toHaveLength(2);
  });

  it("still renders when the store cannot be read or written", async () => {
    const { ctx, settle } = context();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const down = () => {
      throw new Error("D1 is down");
    };
    const broken = { select: down, insert: down } as unknown as Db;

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
