import { describe, expect, it, vi } from "vitest";

import { renderMemo, type Db } from "~/db";
import {
  RENDER_MEMO_MAX_AGE_MS,
  RENDER_MEMO_PRUNE_AFTER_MS,
  memoRender,
} from "~/lib/blog/render-memo.server";

import { createInMemoryDb } from "./helpers/inmemory-db";

// The render a cache miss stores and the next miss reads: the key, the age limit, and a store that fails still rendering.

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

    const first = await memoRender(db, ctx, "blog/a", "Hello", render, NOW);
    await settle();
    const second = await memoRender(db, ctx, "blog/a", "Hello", render, NOW + 1000);

    expect(first).toEqual({ html: "<p>hi</p>", toc: [], version: "v" });
    expect(second).toEqual(first);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("renders again when the source or the scope changes", async () => {
    const { db } = createInMemoryDb();
    const { ctx, settle } = context();
    const render = vi.fn(async () => "x");

    await memoRender(db, ctx, "blog/a", "Hello", render, NOW);
    await settle();
    await memoRender(db, ctx, "blog/a", "Hello, edited", render, NOW);
    await memoRender(db, ctx, "blog/b", "Hello", render, NOW);

    expect(render).toHaveBeenCalledTimes(3);
  });

  it("does not read a row older than an hour", async () => {
    const { db } = createInMemoryDb();
    const { ctx, settle } = context();
    const render = vi.fn(async () => "x");

    await memoRender(db, ctx, "blog/a", "Hello", render, NOW);
    await settle();
    await memoRender(db, ctx, "blog/a", "Hello", render, NOW + RENDER_MEMO_MAX_AGE_MS + 1);

    expect(render).toHaveBeenCalledTimes(2);
  });

  it("prunes rows older than a month when a write prunes", async () => {
    const { db } = createInMemoryDb();
    const { ctx, settle } = context();
    await db.insert(renderMemo).values({ key: "old", value: "1", createdAt: new Date(NOW) });
    vi.spyOn(Math, "random").mockReturnValue(0);

    await memoRender(
      db,
      ctx,
      "blog/a",
      "Hello",
      async () => "x",
      NOW + RENDER_MEMO_PRUNE_AFTER_MS + 1,
    );
    await settle();
    vi.restoreAllMocks();

    const keys = (await db.select({ key: renderMemo.key }).from(renderMemo)).map((r) => r.key);
    expect(keys).not.toContain("old");
    expect(keys).toHaveLength(1);
  });

  it("still renders when the store cannot be read or written", async () => {
    const { ctx, settle } = context();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const down = () => {
      throw new Error("D1 is down");
    };
    const broken = { select: down, insert: down } as unknown as Db;

    const html = await memoRender(broken, ctx, "blog/a", "Hello", async () => "<p>hi</p>", NOW);
    await settle();
    vi.restoreAllMocks();

    expect(html).toBe("<p>hi</p>");
  });
});
