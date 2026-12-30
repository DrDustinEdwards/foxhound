import { describe, expect, it } from "vitest";

import { isCardExpired, isCardExpiringSoon } from "~/lib/recovery/expiring-card";

describe("expiring-card pre-dunning", () => {
  const now = new Date("2026-07-15T00:00:00.000Z");

  it("flags a card expiring this month or next (within 1 month)", () => {
    expect(isCardExpiringSoon(2026, 7, now)).toBe(true);
    expect(isCardExpiringSoon(2026, 8, now)).toBe(true);
    expect(isCardExpiringSoon(2026, 9, now)).toBe(false);
  });

  it("flags an already-expired card as expired, not as expiring soon", () => {
    expect(isCardExpiringSoon(2026, 6, now)).toBe(false);
    expect(isCardExpired(2026, 6, now)).toBe(true);
    expect(isCardExpired(2026, 7, now)).toBe(false);
  });
});
