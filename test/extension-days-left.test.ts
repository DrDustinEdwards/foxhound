import { expect, it, vi } from "vitest";

import { daysLeft, dueText } from "../extension/days-left";
import type { Case } from "../extension/store";

vi.mock("../extension/store", () => ({}));

const NOW = new Date(2026, 11, 26, 15).getTime();
const due = (deadline: Date | null, done = false) =>
  daysLeft({ deadline: deadline?.toISOString() ?? null, done } as Case, NOW);

it("counts days on the calendar, so the last day is today and not one day left", () => {
  expect(due(new Date(2026, 11, 28, 1))).toBe(2);
  expect(due(new Date(2026, 11, 26, 23, 59))).toBe(0);
  expect([0, 1, 2].map(dueText)).toEqual(["due today", "1 day left", "2 days left"]);
});

it("counts nothing once the time has passed, the merchant is done, or there is no date", () => {
  expect(due(new Date(2026, 11, 26, 14))).toBeNull();
  expect(due(new Date(2026, 11, 28), true)).toBeNull();
  expect(due(null)).toBeNull();
});
