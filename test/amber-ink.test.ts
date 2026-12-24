import { readFileSync } from "node:fs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AmberInkFilters } from "~/components/amber-ink";

// Light-theme amber text points at filters by id; a filter the page does not carry would leave that text unfilled.

describe("amber ink", () => {
  it("carries every filter the stylesheet points at", () => {
    const html = renderToStaticMarkup(createElement(AmberInkFilters));
    const css = readFileSync("app/amber-ink.css", "utf8");
    const used = [...css.matchAll(/url\("#([\w-]+)"\)/g)].map((m) => m[1]);
    expect(new Set(used).size).toBe(2);
    for (const id of used) expect(html).toContain(`<filter id="${id}"`);
  });

  it("fills only the light theme, and not for a reader who asks for more contrast", () => {
    const css = readFileSync("app/amber-ink.css", "utf8");
    expect(css).toContain('[data-theme="light"]');
    expect(css).toContain("(prefers-contrast: no-preference)");
    expect(css).toContain("(forced-colors: none)");
  });
});
