import { describe, expect, it } from "vitest";

import { demoWinBackCopyFor } from "~/lib/demo/email-copy";

const ctx = {
  customerName: "Sam Lee",
  amountCents: 4900,
  currency: "usd",
  merchantName: "Teamflow",
};

describe("demoWinBackCopyFor", () => {
  it.each([
    ["Growth", "Your Growth subscription has been canceled", "about your Growth subscription."],
    [null, "Your subscription has been canceled", "about your subscription."],
  ])("names the plan once (%s)", (planName, step1, step3) => {
    const first = demoWinBackCopyFor(1, { ...ctx, planName })?.bodyHtml ?? "";
    const last = demoWinBackCopyFor(3, { ...ctx, planName })?.bodyHtml ?? "";
    expect(first).toContain(step1);
    expect(last).toContain(step3);
    expect(`${first}${last}`).not.toMatch(/your your/i);
  });
});
