import { isThemeChoice, type ThemeChoice } from "capsomer/theme-server";

export type Theme = ThemeChoice;
export const THEMES: readonly Theme[] = ["dark", "light"];

/** What a page is written in when nobody chose: dark, whatever the system is set to (Dustin, 2026-12-25). The theme button still switches it. */
export const DEFAULT_THEME: Theme = "dark";

// Here, not in theme.server.ts, because the header's client script writes it too (site-header.tsx).
export const THEME_COOKIE = "fh_theme";

/** Which theme a request should render under, or null when nobody chose: the page is then written in DEFAULT_THEME. */
export function resolveThemePreference(input: {
  accountTheme: string | null;
  cookieTheme: Theme | null;
}): Theme | null {
  // An account row exists, so it owns the answer.
  if (input.accountTheme !== null) {
    return isThemeChoice(input.accountTheme) ? input.accountTheme : null;
  }
  return input.cookieTheme;
}
