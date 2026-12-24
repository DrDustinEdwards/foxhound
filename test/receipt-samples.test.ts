import { describe, expect, it } from "vitest";

import { DISPUTE_FEE_BPS, RECOVERY_FEE_BPS, RECOVERY_MATURITY_DAYS } from "~/lib/constants";
import { DISPUTE_SAMPLE, RECEIPT_SAMPLES } from "~/lib/marketing/receipt-samples";
import { RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

const cents = (usd: string) => Math.round(Number(usd.slice(1)) * 100);

describe("the home page's sample receipts", () => {
  it("has one for every decline type, in the schedules' order", () => {
    expect(RECEIPT_SAMPLES.map((s) => s.category)).toEqual(Object.keys(RECOVERY_SCHEDULES));
  });

  it("splits each recovered amount by the real fee", () => {
    for (const sample of RECEIPT_SAMPLES) {
      const recovered = cents(sample.recovered);
      expect(cents(sample.fee)).toBe(Math.round((recovered * RECOVERY_FEE_BPS) / 10_000));
      expect(cents(sample.keep)).toBe(recovered - cents(sample.fee));
    }
  });

  it("recovers on a real step of the type's schedule and bills after the hold", () => {
    for (const sample of RECEIPT_SAMPLES) {
      if (sample.wonAtHours === null) continue;
      const hours = RECOVERY_SCHEDULES[sample.category].map((s) => s.offsetHours);
      expect(hours).toContain(sample.wonAtHours);
      expect(sample.steps.at(-1)?.what).toBe(`Held ${RECOVERY_MATURITY_DAYS} days`);
      expect(sample.steps.at(-1)?.when).toBe(
        `Day ${Math.round(sample.wonAtHours / 24) + RECOVERY_MATURITY_DAYS}`,
      );
    }
  });

  it("never shows a card retry on a type the engine does not retry", () => {
    for (const category of ["fraud", "revoked", "unknown"] as const) {
      const sample = RECEIPT_SAMPLES.find((s) => s.category === category);
      expect(sample?.steps.some((s) => s.what === "Card retry")).toBe(false);
    }
  });

  it("recovers nothing and bills nothing on a revoked authorization", () => {
    const revoked = RECEIPT_SAMPLES.find((s) => s.category === "revoked");
    expect(revoked?.wonAtHours).toBeNull();
    expect(revoked?.recovered).toBe("$0.00");
    expect(revoked?.fee).toBe("$0.00");
  });

  it("splits the sample dispute by the real fee", () => {
    const won = cents(DISPUTE_SAMPLE.won);
    expect(cents(DISPUTE_SAMPLE.fee)).toBe(Math.round((won * DISPUTE_FEE_BPS) / 10_000));
    expect(cents(DISPUTE_SAMPLE.keep)).toBe(won - cents(DISPUTE_SAMPLE.fee));
  });
});
