import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  DisputeSampleReceipt,
  HeroReceipts,
  RecoverySampleReceipt,
} from "~/components/hero-receipts";
import { EvidencePreview } from "~/components/disputes-previews";
import { PricePlate } from "~/components/index-rows";
import { DISPUTE_FEE_BPS, RECOVERY_FEE_BPS } from "~/lib/constants";
import { RECEIPT_SAMPLES } from "~/lib/marketing/receipt-samples";

// The public pages' receipts and price plates as they are drawn.

describe("the home page's receipt picker", () => {
  const html = renderToStaticMarkup(createElement(HeroReceipts));

  it("has one radio and one receipt per decline type, wired by the type's key", () => {
    for (const { category } of RECEIPT_SAMPLES) {
      expect(html).toContain(`value="${category}"`);
      expect(html).toContain(`data-receipt="${category}"`);
    }
    expect(html.match(/type="radio"/g)).toHaveLength(RECEIPT_SAMPLES.length);
    expect(html.match(/name="receipt"/g)).toHaveLength(RECEIPT_SAMPLES.length);
  });

  it("checks the first type only", () => {
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html).toMatch(/value="soft"[^>]*checked=""|checked=""[^>]*value="soft"/);
  });

  it("names every disc for a screen reader", () => {
    expect(html).toContain('<span class="cap-sr-only">Soft decline</span>');
  });

  it("marks one recovering step on every recovered receipt and none on the revoked one", () => {
    const recovered = RECEIPT_SAMPLES.filter((s) => s.wonAtHours !== null).length;
    expect(html.match(/data-won=""/g)).toHaveLength(recovered);
  });

  it("shows a recovered amount in green and the revoked receipt's zero in plain ink", () => {
    const recovered = RECEIPT_SAMPLES.filter((s) => s.wonAtHours !== null).length;
    expect(html.match(/<dd class="fh-success">/g)).toHaveLength(recovered);
    expect(html).toContain("<dd>$0.00</dd>");
  });

  it("shows Stripe's free line under every receipt but the one that recovers nothing", () => {
    const recovered = RECEIPT_SAMPLES.filter((s) => s.wonAtHours !== null).length;
    expect(html.match(/Fee \$0\.00/g)).toHaveLength(recovered);
  });
});

describe("the product pages' sample receipts", () => {
  it("draws Recovery's as the soft decline", () => {
    const html = renderToStaticMarkup(createElement(RecoverySampleReceipt));
    expect(html).toContain("Soft decline");
    expect(html).toContain("You keep");
  });

  it("draws Disputes' as a won dispute", () => {
    const html = renderToStaticMarkup(createElement(DisputeSampleReceipt));
    expect(html).toContain('data-decline="dispute"><b aria-hidden="true">D</b>Sample dispute');
    expect(html).toContain("Won $99.00");
  });
});

describe("a product's price plate", () => {
  const plate = (product: "audit" | "recovery" | "disputes" | "intelligence") =>
    renderToStaticMarkup(createElement(PricePlate, { product }));

  it("is outlined and says Free for the free products", () => {
    for (const product of ["audit", "intelligence"] as const) {
      expect(plate(product)).toContain('data-free=""');
      expect(plate(product)).toContain("Free");
    }
  });

  it("is filled and reads its fee from the engine for the paid ones", () => {
    expect(plate("recovery")).not.toContain("data-free");
    expect(plate("recovery")).toContain(`${RECOVERY_FEE_BPS / 100}% of recovered`);
    expect(plate("disputes")).toContain(`${DISPUTE_FEE_BPS / 100}% of won, max $500`);
  });
});

describe("the disputes page's staged evidence preview", () => {
  const html = renderToStaticMarkup(
    createElement(EvidencePreview, {
      evidence: {
        customer: "Sample Customer",
        amount: "$99.00",
        reason: "Subscription canceled",
        fields: [{ label: "Service date", text: "2026-12-18" }],
        narrative: "The customer was charged $99.00.",
      },
    }),
  );

  it("draws the dispute's mark, each field and the narrative under the app's own headings", () => {
    expect(html).toContain('data-decline="dispute"');
    expect(html).toContain("Sample Customer");
    expect(html).toContain("<dt");
    expect(html).toContain("Service date");
    expect(html).toContain("2026-12-18");
    expect(html).toContain("Staged evidence");
    expect(html).toContain("Evidence narrative");
    expect(html).toContain("The customer was charged $99.00.");
  });
});
