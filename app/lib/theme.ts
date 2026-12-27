import { isThemeChoice, type ThemeChoice } from "capsomer/theme-server";

export type Theme = ThemeChoice;
export const THEMES: readonly Theme[] = ["dark", "light"];

/** Dark whatever the system is set to (Dustin, 2026-12-25). */
export const DEFAULT_THEME: Theme = "dark";

// Here, not in theme.server.ts, because the header's client script writes it too (site-header.tsx).
export const THEME_COOKIE = "fh_theme";

export function resolveThemePreference(input: {
  accountTheme: string | null;
  cookieTheme: Theme | null;
}): Theme | null {
  // An account row owns the answer.
  if (input.accountTheme !== null) {
    return isThemeChoice(input.accountTheme) ? input.accountTheme : null;
  }
  return input.cookieTheme;
}
