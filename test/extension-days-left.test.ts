import { expect, it, vi } from "vitest";

import { daysLeft, dueText } from "../extension/days-left";
import type { Case } from "../extension/store";

const store = vi.hoisted(() => ({ captures: [] as unknown[], removed: [] as string[] }));
vi.mock("../extension/store", () => ({
  list: async (name: string) => (name === "captures" ? store.captures : []),
  remove: async (_: string, id: string) => void store.removed.push(id),
  onChange: () => () => {},
}));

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

it("drops an unsaved picture after 30 days when the worker starts, and keeps the rest", async () => {
  // Every chrome.* call the worker makes at its start answers nothing.
  const anything: object = new Proxy(async () => {}, {
    get: (_, key) => (key === "then" ? undefined : anything),
  });
  vi.stubGlobal("chrome", anything);
  const taken = (days: number) => Date.now() - days * 24 * 60 * 60 * 1000;
  store.captures = [
    { id: "old", kind: null, takenAt: taken(31) },
    { id: "new", kind: null, takenAt: taken(29) },
    { id: "saved", kind: "refund_policy", takenAt: taken(90) },
  ];
  await import("../extension/service-worker");
  await vi.waitFor(() => expect(store.removed).toEqual(["old"]));
  vi.unstubAllGlobals();
});
