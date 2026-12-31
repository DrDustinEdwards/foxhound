import { Link } from "capsomer/react/link";
import { initials } from "capsomer/behavior/avatar";
import { type HeaderAccount, type LinkProps } from "capsomer/react/site-header";

import "~/site-header.css";
import { PLATFORM_LINKS } from "~/lib/nav/manifest";
import { DEFAULT_THEME, THEME_COOKIE, type Theme } from "~/lib/theme";

// What the public site, the merchant app and the admin share in Capsomer's site header (capsomer/react/site-header): the wordmark, the link renderer, the avatar menu, and where the theme button saves a choice.

export const THEME_PREF_KEY = "fh-theme";

// Routes that leave the React Router app (a POST endpoint, Stripe's OAuth hop,
// Cloudflare Access) get a plain anchor and a full document load. /admin is one: Access signs the person in on the page
// itself, and does not cover the /admin.data request a client-side navigation makes, which would answer 404.
const DOCUMENT_HREF = /^(\/(api|connect|cdn-cgi|demo)(\/|$)|\/admin$|https?:)/;

/** Capsomer's links as React Router's. An account row in the business
 *  switcher is no link: Capsomer draws it as a button (its onClick switches). */
export function renderHeaderLink({ href, children, onClick, ...rest }: LinkProps) {
  if (DOCUMENT_HREF.test(href)) {
    return (
      <a href={href} onClick={onClick} {...rest}>
        {children}
      </a>
    );
  }
  return (
    <Link to={href} onClick={onClick} {...rest}>
      {children}
    </Link>
  );
}

/** Whether `pathname` is `to` or, unless `end`, a page under it. */
export function isOn(pathname: string, to: string, end = false): boolean {
  return pathname === to || (!end && pathname.startsWith(`${to}/`));
}

/** The business's rows in the avatar menu, under its name. Every settings page is in the
 *  settings sidebar, so the menu stays short. */
const BUSINESS_ROW_LABELS = ["Settings", "Billing"] as const;

export function businessRows(hasAccount: boolean) {
  return BUSINESS_ROW_LABELS.flatMap((label) =>
    PLATFORM_LINKS.filter((l) => l.label === label),
  ).filter((l) => !l.requiresAccount || hasAccount);
}

/** The row of `links` for the page you are on: the longest match, so
 *  /settings/team marks Team and not Settings too. */
export function currentRow<T extends { to: string; end?: boolean }>(
  pathname: string,
  links: T[],
): T | undefined {
  return links
    .filter((l) => isOn(pathname, l.to, l.end))
    .sort((a, b) => b.to.length - a.to.length)[0];
}

export function merchantAccountMenu({
  name,
  email,
  businessName,
  hasAccount,
  isAdmin,
  pathname,
  onSignOut,
}: {
  name: string | null;
  email: string;
  businessName: string | null;
  hasAccount: boolean;
  isAdmin: boolean;
  pathname: string;
  onSignOut: () => void;
}): HeaderAccount {
  const rows = businessRows(hasAccount);
  const current = currentRow(pathname, rows);
  return {
    name: name || email,
    initials: initials(name, email),
    detail: name ? email : undefined,
    groups: [
      {
        label: businessName ?? undefined,
        links: rows.map((l) => ({ label: l.label, href: l.to, current: l === current })),
      },
      {
        links: [
          { label: "Help", href: "/help", current: isOn(pathname, "/help") },
          ...(isAdmin ? [{ label: "Admin", href: "/admin" }] : []),
        ],
      },
    ],
    onSignOut,
  };
}

/** The server resolves the theme (the account's stored choice, else the cookie) and Capsomer copies it into browser memory before reading it. A signed-in switch saves to accounts.theme through /api/theme, anyone else's to the cookie. A failed write never switches the page back; the next request reconciles. */
export function themeMemory(save: "account" | "cookie", initial: Theme | null) {
  const themeInitial = initial ?? DEFAULT_THEME;
  return save === "account"
    ? { themeInitial, onThemeSave: saveAccountTheme }
    : { themeInitial, themeCookie: THEME_COOKIE };
}

function saveAccountTheme(theme: Theme): Promise<Response> {
  return fetch("/api/theme", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ theme }),
  });
}
