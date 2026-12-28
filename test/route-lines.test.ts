import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BlogRecoveryFork } from "~/components/blog/blog-recovery-fork";
import { PaymentLine, ScheduleChart } from "~/components/route-lines";
import { isRetryStep, RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

// The home page's route drawings are read from the engine's schedules, so a schedule change redraws them.

const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("route lines", () => {
  it("draws one stop for every step of every decline type's schedule", () => {
    const html = renderToStaticMarkup(createElement(ScheduleChart));
    const steps = Object.values(RECOVERY_SCHEDULES).flat();
    const retries = steps.filter((s) => isRetryStep(s.stepType)).length;
    // The key under the chart draws one of each.
    expect(count(html, 'data-step="retry"')).toBe(retries + 1);
    expect(count(html, 'data-step="email"')).toBe(steps.length - retries + 1);
    expect(count(html, "data-decline=")).toBe(Object.keys(RECOVERY_SCHEDULES).length);
  });

  it("follows the sample payment to the retry that paid it and splits the money", () => {
    const html = renderToStaticMarkup(createElement(PaymentLine));
    expect(count(html, "data-won")).toBe(1);
    expect(html).toContain("Paid");
    expect(html).toContain("$149.00");
    expect(html).toContain("$29.80");
    expect(html).toContain("$119.20");
  });
});

describe("the blog's recovery fork", () => {
  it("draws one stop for every step of its three schedules", () => {
    const html = renderToStaticMarkup(createElement(BlogRecoveryFork));
    const { soft, network, expired } = RECOVERY_SCHEDULES;
    const steps = [...soft, ...network, ...expired];
    const retries = steps.filter((s) => isRetryStep(s.stepType)).length;
    expect(count(html, 'data-step="retry"')).toBe(retries);
    expect(count(html, 'data-step="email"')).toBe(steps.length - retries);
    expect(count(html, "data-decline=")).toBe(3);
  });
});
