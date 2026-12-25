import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";

import { RecoveryCalculator } from "~/components/recovery-calculator";
import { RECOVERY_FEE_BPS } from "~/lib/constants";
import { STRIPE_RECOVERY_RATE_PERCENT } from "~/lib/marketing/statistics";

// On a page that does not hydrate, islands/calculator.ts does the math from what this markup carries. Without the
// settings attribute every figure it writes is NaN.
describe("the calculator's markup, as its island reads it", () => {
  const router = createMemoryRouter([
    { path: "/", element: createElement(RecoveryCalculator, { heading: null }) },
  ]);
  const html = renderToStaticMarkup(createElement(RouterProvider, { router }));

  it("carries the island's name and its two settings", () => {
    expect(html).toContain('data-island="calculator"');
    const props = /data-props="([^"]+)"/.exec(html)?.[1]?.replaceAll("&quot;", '"');
    expect(JSON.parse(props ?? "null")).toEqual({
      stripeRecoveryRatePercent: STRIPE_RECOVERY_RATE_PERCENT,
      recoveryFeeBps: RECOVERY_FEE_BPS,
    });
  });

  it("names every figure and slider the island writes or reads", () => {
    for (const name of [
      "failedRevenue",
      "stripeRecovers",
      "remaining",
      "foxhoundRecovers",
      "stillUnpaid",
      "foxhoundFee",
      "netGainAnnual",
      "netGain",
    ])
      expect(html).toContain(`data-calc="${name}"`);
    for (const id of ["mrr-slider", "failure-share-slider", "recovery-share-slider"])
      expect(html).toContain(`id="${id}"`);
  });

  // The summary line and the bar both show what Foxhound recovers, so the island writes every match of a name.
  it("shows what Foxhound recovers in two places, with one figure", () => {
    const shown = [...html.matchAll(/data-calc="foxhoundRecovers"[^>]*>([^<]+)</g)].map(
      (m) => m[1],
    );
    expect(shown).toHaveLength(2);
    expect(shown[0]).toBe(shown[1]);
  });
});
