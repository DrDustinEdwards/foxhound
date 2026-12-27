import { matchRoutes, type RouteObject } from "react-router";
import { describe, expect, it } from "vitest";

import routes from "~/routes";

// A product typed bare (/disputes and the others) lands on its dashboard, not the 404 page.

type Entry = { id?: string; file: string; path?: string; index?: boolean; children?: Entry[] };

function tree(entries: Entry[]): RouteObject[] {
  return entries.map((entry) =>
    entry.index
      ? { id: entry.id ?? entry.file, index: true, path: entry.path }
      : { id: entry.id ?? entry.file, path: entry.path, children: tree(entry.children ?? []) },
  );
}

describe("a product's bare path", () => {
  it.each([
    ["/disputes", "/disputes/dashboard", 302],
    ["/recovery", "/recovery/dashboard", 302],
    ["/intelligence", "/intelligence/dashboard", 302],
    // The audit's old second page, gone for good.
    ["/product/audit", "/audit", 301],
  ])("%s redirects to %s", async (path, home, status) => {
    const matched = matchRoutes(tree(routes as Entry[]), path);
    const leaf = (routes as Entry[]).find((e) => e.id === matched?.at(-1)?.route.id);
    expect(leaf?.file, `${path} matches the redirect, not the 404 page`).toBe(
      "./routes/product-home.ts",
    );
    const { loader } = await import("~/routes/product-home");
    const response = loader({
      request: new Request(`https://foxhoundapp.com${path}`),
    } as Parameters<typeof loader>[0]);
    expect(response.status).toBe(status);
    expect(response.headers.get("Location")).toBe(home);
  });

  it("still leaves the dashboard and a dispute's own page where they are", () => {
    const ids = (path: string) =>
      matchRoutes(tree(routes as Entry[]), path)?.map((m) => m.route.id);
    expect(ids("/disputes/dashboard")?.at(-1)).toBe("./routes/app/disputes/index.tsx");
    expect(ids("/disputes/dp_123")?.at(-1)).toBe("./routes/app/disputes/detail.tsx");
  });
});
