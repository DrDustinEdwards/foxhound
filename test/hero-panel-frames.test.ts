import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

import { HeroPanel } from "~/components/hero-panel";
import { FINAL_FRAME, FRAMES, HERO_PAYMENTS } from "~/lib/marketing/hero-panel-frames";

const cents = (money: string) => Math.round(Number(money.replace(/[$,]/g, "")) * 100);

describe("the home hero's frames", () => {
  it("keep one sample month: recovered plus at risk is the same total in every frame", () => {
    const totals = FRAMES.map((f) => cents(f.recovered) + cents(f.atRisk));
    expect(new Set(totals)).toEqual(new Set([321_700]));
  });

  it("show a rate that is recovered over that total", () => {
    for (const f of FRAMES)
      expect(f.rate).toBe(`${Math.round((cents(f.recovered) / 321_700) * 100)}%`);
  });

  it("move by the payments listed under the panel, in order", () => {
    for (let i = 1; i < FRAMES.length; i++) {
      const back = cents(HERO_PAYMENTS[i - 1]!.amount);
      expect(cents(FRAMES[i]!.recovered) - cents(FRAMES[i - 1]!.recovered)).toBe(back);
      expect(cents(FRAMES[i - 1]!.atRisk) - cents(FRAMES[i]!.atRisk)).toBe(back);
    }
    // What is still at risk at the end is the payments that have not come back.
    const left = HERO_PAYMENTS.slice(FINAL_FRAME).reduce((sum, p) => sum + cents(p.amount), 0);
    expect(cents(FRAMES[FINAL_FRAME]!.atRisk)).toBe(left);
  });

  it("count the payments still in recovery", () => {
    FRAMES.forEach((f, i) =>
      expect(f.inRecovery).toMatch(new RegExp(`^${HERO_PAYMENTS.length - i} payment`)),
    );
  });
});

describe("the hero panel's first draw", () => {
  it("is the first frame, with every payment still in recovery", () => {
    const html = renderToStaticMarkup(createElement(HeroPanel));
    expect(html).toContain(FRAMES[0]!.recovered);
    expect(html).toContain(FRAMES[0]!.atRisk);
    expect(html.match(/In recovery/g)).toHaveLength(HERO_PAYMENTS.length);
    expect(html).not.toContain("data-recovered");
  });
});
