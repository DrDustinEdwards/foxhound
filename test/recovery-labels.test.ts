import { describe, expect, it } from "vitest";

import { recoveryLifecycleStatus, recoveryLifecycleTone } from "~/lib/recovery/labels";

const AT = new Date("2026-07-18");

describe("recoveryLifecycleStatus / recoveryLifecycleTone", () => {
  it.each([
    {
      name: "a clean recovery",
      refundedAt: null,
      disputedAt: null,
      status: "recovered",
      tone: "success",
    },
    {
      name: "a refunded recovery",
      refundedAt: AT,
      disputedAt: null,
      status: "refunded",
      tone: "failure",
    },
    {
      name: "a disputed recovery",
      refundedAt: null,
      disputedAt: AT,
      status: "disputed",
      tone: "failure",
    },
  ])("$name reads as $status/$tone", ({ refundedAt, disputedAt, status, tone }) => {
    const row = { refundedAt, disputedAt };
    expect(recoveryLifecycleStatus(row)).toBe(status);
    expect(recoveryLifecycleTone(row)).toBe(tone);
  });
});
