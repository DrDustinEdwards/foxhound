import type { Theme } from "~/lib/theme";

type ThemeChoiceOutcome = "saved" | "failed" | "demo";

/**
 * IN THE DEMO IT SAVES NOTHING: /api/theme writes the signed-in person's own account, so viewing the demo over
 * their session would otherwise change their real account.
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
