import { describe, expect, it } from "vitest";

import { DECLINE_CATEGORIES } from "~/lib/constants";
import { isRetryable } from "~/lib/recovery/decline";
import { CATEGORY_STATUS_LABEL } from "~/lib/decline-codes/presentation";

describe("CATEGORY_STATUS_LABEL", () => {
  it("only claims automatic retry for categories decline.ts actually marks retryable", () => {
    for (const category of DECLINE_CATEGORIES) {
      expect(CATEGORY_STATUS_LABEL[category] === "Retries automatically").toBe(
        isRetryable(category),
      );
    }
  });
});
