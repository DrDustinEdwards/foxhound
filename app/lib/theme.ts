import { isThemeChoice, type ThemeChoice } from "capsomer/theme-server";

export type Theme = ThemeChoice;
export const THEMES: readonly Theme[] = ["dark", "light"];

/** What a page is written in when nobody chose: dark, as Capsomer's Foxhound entry draws a page with no data-theme, so a browser without scripts gets one whole theme. */
export const DEFAULT_THEME: Theme = "dark";

/** Runs in the head, before the stylesheets, on a page nobody chose a theme for: a reader whose system is light gets light from the first paint. A script because Capsomer's Foxhound neutrals do not follow prefers-color-scheme on their own. */
export const SYSTEM_THEME_SCRIPT = `if(matchMedia("(prefers-color-scheme: light)").matches)document.documentElement.setAttribute("data-theme","light")`;

// Here, not in theme.server.ts, because the header's client script writes it too (site-header.tsx).
export const THEME_COOKIE = "fh_theme";

/** Which theme a request should render under, or null when nobody chose: the page then follows the system (SYSTEM_THEME_SCRIPT), which only the browser knows. */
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
