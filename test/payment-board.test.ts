import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PaymentBoard } from "~/components/payment-board";
import { DECLINE_PICK_ID, EmailSamples } from "~/components/email-samples";
import { ScheduleChart } from "~/components/schedule-chart";
import { EMAIL_SAMPLES } from "~/lib/marketing/email-samples";
import { paymentBoard } from "~/lib/marketing/payment-board";
import {
  EXPIRED_RETRY_DAY,
  RECEIPT_SAMPLES,
  SAMPLE_PAYMENT,
} from "~/lib/marketing/receipt-samples";
import { isRetryStep, RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

// The home page's board, chart and emails say only what the engine's schedules and the sample payments say.

describe("the payment board's frames", () => {
  const board = paymentBoard();
  const last = board.clock.length - 1;

  it("starts with every payment declined and nothing recovered", () => {
    for (const row of board.rows) {
      expect(row.text[0]).toMatch(/DECLINED$/);
      expect(row.state[0]).toBe("failed");
    }
    expect(board.totals[0]).toEqual(["$0.00", "$0.00", "$0.00"]);
  });

  it("names a step only at an hour that type's schedule acts", () => {
    for (const row of board.rows) {
      const schedule = RECOVERY_SCHEDULES[row.category];
      for (const text of row.text.slice(1)) {
        const step = /(RETRY|EMAIL) (?:(\d+)H|DAY (\d+))$/.exec(text);
        if (!step) continue;
        const retry = step[1] === "RETRY";
        const hours = step[2] ? Number(step[2]) : Number(step[3]) * 24;
        expect(
          schedule.some((s) => s.offsetHours === hours && isRetryStep(s.stepType) === retry),
          `${row.category}: ${text}`,
        ).toBe(true);
      }
    }
  });

  it("never retries a card for suspected fraud", () => {
    const fraud = board.rows.find((row) => row.category === "fraud");
    expect(fraud?.text.join(" ")).not.toContain("RETRY");
  });

  it("ends each payment where its sample ends, and adds up what was recovered", () => {
    for (const sample of RECEIPT_SAMPLES) {
      const row = board.rows.find((r) => r.category === sample.category);
      expect(row?.state[last]).toBe(sample.wonAtHours === null ? "stopped" : "paid");
    }
    const recovered = RECEIPT_SAMPLES.reduce((sum, s) => sum + s.recoveredCents, 0);
    const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
    expect(board.totals[last]).toEqual([
      dollars(recovered),
      dollars(recovered * 0.2),
      dollars(recovered * 0.8),
    ]);
  });

  it("holds every frame in the tiles it has", () => {
    for (const row of board.rows)
      for (const text of row.text) expect(text.length).toBeLessThanOrEqual(board.width.row);
    for (const word of board.clock) expect(word.length).toBeLessThanOrEqual(board.width.clock);
  });
});

describe("the payment board as drawn", () => {
  const html = renderToStaticMarkup(createElement(PaymentBoard));

  it("is drawn at its last frame, so it reads complete with no script", () => {
    expect(html).toContain('data-state="paid"');
    expect(html).toContain('data-state="stopped"');
    expect(html).not.toContain('data-state="failed"');
  });

  it("gives a screen reader each payment in words, not tile by tile", () => {
    expect(html).toContain("$149, retry day 2");
  });

  it("points each row at that type's email", () => {
    for (const { category } of RECEIPT_SAMPLES)
      expect(html).toContain(`for="${DECLINE_PICK_ID}${category}"`);
  });

  it("keeps Play again hidden until the script can play it", () => {
    expect(html).toMatch(/<button[^>]*hidden=""[^>]*>Play again/);
  });
});

describe("the schedule chart on the home page", () => {
  const html = renderToStaticMarkup(
    ScheduleChart({
      pick: DECLINE_PICK_ID,
      ring: { category: SAMPLE_PAYMENT.category, hours: SAMPLE_PAYMENT.wonAtHours },
    }),
  );

  it("rings the one retry that got the sample payment paid", () => {
    // One stop on the chart, and its entry in the key.
    expect(html.match(/data-ring="" data-tip=/g)).toHaveLength(1);
    expect(html.match(/data-ring=""/g)).toHaveLength(2);
  });

  it("says what every stop is", () => {
    const stops = Object.values(RECOVERY_SCHEDULES).reduce((n, steps) => n + steps.length, 0);
    expect(html.match(/data-tip="/g)).toHaveLength(stops);
  });
});

describe("the days the home page names", () => {
  it("are the sample's recovering retry and the expired card's one retry", () => {
    expect(SAMPLE_PAYMENT.wonOnDay).toBe(2);
    expect(EXPIRED_RETRY_DAY).toBe(21);
  });
});

describe("the home page's sample emails", () => {
  const html = renderToStaticMarkup(createElement(EmailSamples));

  it("has one for each decline type, and the first is chosen", () => {
    expect(EMAIL_SAMPLES.map((s) => s.category)).toEqual(RECEIPT_SAMPLES.map((s) => s.category));
    expect(html.match(/data-mail=/g)).toHaveLength(EMAIL_SAMPLES.length);
    expect(html.match(/type="radio"/g)).toHaveLength(EMAIL_SAMPLES.length);
    expect(html.match(/checked=""/g)).toHaveLength(1);
  });

  it("says the samples are the demo's, and labels the generator as AI", () => {
    expect(html).toContain("Sample first email, from the demo account");
    expect(html).toContain("Write a new one with AI");
  });
});
