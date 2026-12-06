import { describe, expect, it } from "vitest";

import { safeCanonicalUrl } from "~/lib/seo/meta";

describe("safeCanonicalUrl", () => {
  it("keeps an absolute https URL", () => {
    expect(safeCanonicalUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
  });

  it.each([
    ["a relative path", "/blog/x"],
    ["a protocol-relative URL", "//example.com/x"],
    ["http", "http://example.com/x"],
    ["javascript:", "javascript:alert(1)"],
    ["credentials", "https://user:pass@example.com/x"],
    ["a username alone", "https://user@example.com/x"],
    ["text that is not a URL", "not a url"],
    ["empty", ""],
  ])("refuses %s", (_name, value) => {
    expect(safeCanonicalUrl(value)).toBeNull();
  });

  it("refuses null and undefined", () => {
    expect(safeCanonicalUrl(null)).toBeNull();
    expect(safeCanonicalUrl(undefined)).toBeNull();
  });
});
