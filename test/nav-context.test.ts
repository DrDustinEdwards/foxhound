import { describe, expect, it } from "vitest";

import { resolveNavContext } from "~/lib/nav/context";

// The app shell's nav context comes from the path alone: a product page highlights its product, any other page the console.
describe("resolveNavContext", () => {
  it.each([
    ["a product page highlights that product", "/recovery/dashboard", "recovery", false],
    ["a platform page highlights the console", "/settings", "dashboard", true],
  ])("%s", (_label, path, activeProductKey, isPlatformPage) => {
    expect(resolveNavContext(path)).toEqual({ activeProductKey, isPlatformPage });
  });
});
