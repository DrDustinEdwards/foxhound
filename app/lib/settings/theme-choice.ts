import type { Theme } from "~/lib/theme";

// The account page's theme save. Client-safe.

type ThemeChoiceOutcome = "saved" | "failed" | "demo";

/**
 * Save a theme choice to the account through /api/theme. IN THE DEMO IT SAVES NOTHING. /api/theme
 * writes the signed-in person's own active account, so a person viewing the demo over their session
 * would otherwise change their real account from a read-only page.
 */
export async function chooseTheme(
  theme: Theme,
  opts: { isDemo: boolean },
): Promise<ThemeChoiceOutcome> {
  if (opts.isDemo) return "demo";
  try {
    const res = await fetch("/api/theme", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme }),
    });
    return res.ok ? "saved" : "failed";
  } catch {
    return "failed";
  }
}
