import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

import { SYSTEM_THEME_SCRIPT } from "~/lib/theme";

// The script runs in the head for a reader who chose no theme. Run here as the browser would, against a stand-in for the two globals it touches.

function run(systemIsLight: boolean): string | null {
  let theme: string | null = null;
  const matchMedia = (query: string) => ({
    matches: query === "(prefers-color-scheme: light)" && systemIsLight,
  });
  const document = {
    documentElement: {
      setAttribute: (name: string, value: string) => {
        if (name === "data-theme") theme = value;
      },
    },
  };
  runInNewContext(SYSTEM_THEME_SCRIPT, { matchMedia, document });
  return theme;
}

describe("SYSTEM_THEME_SCRIPT", () => {
  it("turns the page light when the system is light", () => {
    expect(run(true)).toBe("light");
  });
  it("leaves the server's dark page alone when the system is dark", () => {
    expect(run(false)).toBeNull();
  });
});
