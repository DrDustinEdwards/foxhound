import { isThemeChoice, type ThemeChoice } from "capsomer/theme-server";

export type Theme = ThemeChoice;
export const THEMES: readonly Theme[] = ["dark", "light"];

export const DEFAULT_THEME: Theme = "dark";

// Here, not in theme.server.ts, because the header's client script writes it too (site-header.tsx).
export const THEME_COOKIE = "fh_theme";

/** Which theme a request should render under. */
export function resolveThemePreference(input: {
  accountTheme: string | null;
  cookieTheme: Theme | null;
}): Theme {
  // An account row exists, so it owns the answer.
  if (input.accountTheme !== null) {
    return isThemeChoice(input.accountTheme) ? input.accountTheme : DEFAULT_THEME;
  }
  return input.cookieTheme ?? DEFAULT_THEME;
}
