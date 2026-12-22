import { describe, expect, it } from "vitest";

import {
  DECLINE_CODES,
  DECLINE_CODES_PATH,
  declineCodePath,
  getDeclineCodeView,
} from "~/lib/decline-codes/codes";
import { loader } from "~/routes/decline-codes/code";
import { codePagePaths } from "~/routes/files/sitemap";

describe("decline-code page addresses", () => {
  it("join words with hyphens", () => {
    expect(declineCodePath("insufficient_funds")).toBe(`${DECLINE_CODES_PATH}/insufficient-funds`);
    for (const { code } of DECLINE_CODES) {
      expect(declineCodePath(code)).not.toContain("_");
    }
  });

  it("resolve from the hyphenated address only", () => {
    expect(getDeclineCodeView("insufficient-funds")?.code).toBe("insufficient_funds");
    expect(getDeclineCodeView("insufficient_funds")).toBeNull();
  });

  it("send the old underscore address to the hyphenated one for good", () => {
    const context = { get: () => ({ env: {} }) };
    let thrown: unknown;
    try {
      loader({ params: { code: "do_not_honor" }, context } as never);
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Response).status).toBe(301);
    expect((thrown as Response).headers.get("Location")).toBe(`${DECLINE_CODES_PATH}/do-not-honor`);
  });

  it("list the hyphenated addresses in the sitemap", () => {
    const paths = codePagePaths().filter((p) => p.startsWith(`${DECLINE_CODES_PATH}/`));
    expect(paths.length).toBe(DECLINE_CODES.length);
    expect(paths.every((p) => !p.includes("_"))).toBe(true);
  });
});
