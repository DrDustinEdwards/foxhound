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

  it("points at a filter only inside the light theme, and not for a reader who asks for more contrast", () => {
    const css = readFileSync("app/amber-ink.css", "utf8");
    const media = css.indexOf(
      "@media screen and (prefers-contrast: no-preference) and (forced-colors: none) {",
    );
    const light = css.indexOf(':root[data-theme="light"][data-cap-site="foxhound"] {');
    const defs = css.indexOf(".fh-amber-ink-defs {");
    expect(media).toBeGreaterThan(-1);
    expect(light).toBeGreaterThan(media);
    // Every use sits between the light-theme block's opening and the rules that follow the media query.
    for (const m of css.matchAll(/filter: url\(/g)) {
      expect(m.index).toBeGreaterThan(light);
      expect(m.index).toBeLessThan(defs);
    }
    expect(css.slice(0, light)).not.toContain("filter:");
  });
});
