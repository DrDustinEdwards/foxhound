import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";

import { DocWidget } from "~/components/docs/doc-widgets";
import { classifyDecline } from "~/lib/recovery/decline";
import { DECLINE_CATEGORY_LABELS } from "~/lib/recovery/labels";
import { DOC_GUIDES, getDocGuide } from "~/lib/marketing/docs-content";
import { IN_REVIEW_GUIDES } from "~/lib/marketing/docs-tools";
import DocsIndexPage from "~/routes/docs/index";

import { routePaths } from "./helpers/route-paths";

function render(): string {
  const page = createElement(DocsIndexPage);
  const router = createMemoryRouter([{ path: "*", element: page }], { initialEntries: ["/docs"] });
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

/** Every link target in the docs column (fh-mk-body), in page order. */
function links(html: string): string[] {
  const col = html.indexOf("fh-mk-body");
  expect(col, "the docs column is on the page").toBeGreaterThan(-1);
  return [...html.slice(col).matchAll(/<a [^>]*?href="([^"]+)"/g)].map((m) => m[1]!);
}

describe("/docs index", () => {
  const html = render();

  it("points every link at a route that exists in app/routes.ts", () => {
    const paths = routePaths();
    expect(paths.has("/docs"), "the matcher finds a known route").toBe(true);
    for (const to of links(html)) {
      if (to.startsWith("mailto:")) continue;
      const known = paths.has(to) || (to.startsWith("/docs/") && paths.has("/docs/:slug"));
      expect(known, `${to} is a route`).toBe(true);
    }
  });
});

function renderWidget(name: Parameters<typeof DocWidget>[0]["name"]): string {
  return renderToStaticMarkup(
    createElement(MemoryRouter, null, createElement(DocWidget, { name })),
  );
}

// The widgets read the engine's own constants, so a picture cannot drift from the code.
describe("docs widgets", () => {
  it("every decline code the guide names classifies into the category it is shown under", () => {
    const html = renderWidget("decline-categories");
    for (const [category, label] of Object.entries(DECLINE_CATEGORY_LABELS)) {
      const start = html.indexOf(`data-category="${category}"`);
      expect(start, `${label} card`).toBeGreaterThanOrEqual(0);
      const end = html.indexOf("data-category=", start + 1);
      const card = html.slice(start, end === -1 ? undefined : end);
      const codes = [...card.matchAll(/<code[^>]*>([a-z_]+)<\/code>/g)].map((m) => m[1]!);
      if (category !== "unknown")
        expect(codes.length, `${category} names codes`).toBeGreaterThan(0);
      for (const code of codes) expect(classifyDecline(code), code).toBe(category);
    }
  });
});

describe("a guide whose tool is still in review", () => {
  it("opens at its own address and is on no list", () => {
    for (const { slug } of IN_REVIEW_GUIDES) {
      expect(getDocGuide(slug)?.slug).toBe(slug);
      expect(DOC_GUIDES.some((guide) => guide.slug === slug)).toBe(false);
    }
    expect(getDocGuide("intercom")?.heading).toBe("Foxhound in Intercom");
  });
});
