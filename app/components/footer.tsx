import { copyright } from "capsomer/behavior/family-footer";
import { useLocation } from "react-router";
import { Link } from "capsomer/react/link";

import { SOCIAL_LINKS, STRIPE_APP_LISTING_URL } from "~/lib/constants";
import { Wordmark } from "./wordmark";

export const COLUMNS: {
  heading: string;
  links: { to: string; label: string }[];
}[] = [
  {
    heading: "Product",
    links: [
      { to: "/audit", label: "Audit" },
      { to: "/product/recovery", label: "Recovery" },
      { to: "/product/disputes", label: "Disputes" },
      { to: "/product/intelligence", label: "Intelligence" },
      { to: STRIPE_APP_LISTING_URL, label: "Stripe App" },
      { to: "/tools/dispute-evidence-extension", label: "Chrome extension" },
    ],
  },
  {
    heading: "Explore",
    links: [
      { to: "/pricing", label: "Pricing" },
      { to: "/demos", label: "Demos" },
      { to: "/features", label: "Features" },
      { to: "/tools", label: "Free tools" },
    ],
  },
  {
    heading: "Resources",
    links: [
      { to: "/docs", label: "Docs" },
      { to: "/blog", label: "Blog" },
      { to: "/decline-codes", label: "Decline codes" },
      { to: "/about", label: "About" },
      { to: "/contact", label: "Contact" },
    ],
  },
  {
    heading: "Legal",
    links: [
      { to: "/privacy", label: "Privacy" },
      { to: "/terms", label: "Terms" },
      { to: "/security", label: "Security" },
      { to: "/accessibility", label: "Accessibility" },
    ],
  },
];

// A footer link highlights only on its own page, never on a child route (strict equality of pathname and href).
function LinkColumn({
  heading,
  links,
  pathname,
}: {
  heading: string;
  links: { to: string; label: string }[];
  pathname: string;
}) {
  return (
    <div className="cap-stack" data-gap="4">
      <h2 className="cap-label fh-mono">{heading}</h2>
      <ul className="cap-stack" data-gap="3">
        {links.map((link) => (
          <li key={link.to}>
            <Link to={link.to} aria-current={pathname === link.to ? "page" : undefined}>
              {link.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Each mark is its owner's logo, from Simple Icons.
const SOCIAL_MARKS: Record<string, string> = {
  X: "M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z",
  Bluesky:
    "M5.202 2.857C7.954 4.922 10.913 9.11 12 11.358c1.087-2.247 4.046-6.436 6.798-8.501C20.783 1.366 24 .213 24 3.883c0 .732-.42 6.156-.667 7.037-.856 3.061-3.978 3.842-6.755 3.37 4.854.826 6.089 3.562 3.422 6.299-5.065 5.196-7.28-1.304-7.847-2.97-.104-.305-.152-.448-.153-.327 0-.121-.05.022-.153.327-.568 1.666-2.782 8.166-7.847 2.97-2.667-2.737-1.432-5.473 3.422-6.3-2.777.473-5.899-.308-6.755-3.369C.42 10.04 0 4.615 0 3.883c0-3.67 3.217-2.517 5.202-1.026",
};

// Marketing adds the link columns and the social links; auth adds Privacy and Terms to the bottom row so visitors can read
// them before creating an account; app is the bottom row alone.
export type FooterVariant = "marketing" | "app" | "auth";

const AUTH_LEGAL_LINKS = [
  { to: "/privacy", label: "Privacy" },
  { to: "/terms", label: "Terms" },
];

export function Footer({ variant = "marketing" }: { variant?: FooterVariant } = {}) {
  const { pathname } = useLocation();
  const bottomLinks =
    variant === "auth"
      ? { label: "Legal", links: AUTH_LEGAL_LINKS }
      : variant === "marketing"
        ? { label: "Social", links: SOCIAL_LINKS }
        : null;

  return (
    <footer className="cap-site-footer fh-footer">
      <div className="cap-page fh-cap">
        {variant === "marketing" ? (
          <nav aria-label="Footer" className="fh-footer-columns">
            <div className="cap-stack" data-gap="4">
              <Link to="/">
                <Wordmark tone="chrome" />
              </Link>
              <p className="cap-site-footer-note">
                Failed-payment recovery and dispute evidence for Stripe merchants.
              </p>
            </div>
            {COLUMNS.map((col) => (
              <LinkColumn
                key={col.heading}
                heading={col.heading}
                links={col.links}
                pathname={pathname}
              />
            ))}
          </nav>
        ) : null}

        <div
          className="cap-cluster fh-footer-bar"
          data-align="center"
          data-gap="5"
          data-ruled={variant === "marketing" ? "" : undefined}
        >
          <span className="fh-footer-mark" aria-hidden />
          <span className="cap-site-footer-note fh-mono fh-tiny">
            {copyright("Foxhound")}, part of Foxing LLC.
          </span>
          {bottomLinks ? (
            <nav
              aria-label={bottomLinks.label}
              className="cap-site-footer-links fh-mono fh-tiny"
              data-links="quiet"
            >
              {bottomLinks.links.map((link) => (
                <Link key={link.to} to={link.to}>
                  {SOCIAL_MARKS[link.label] ? (
                    <svg
                      className="fh-social-mark"
                      viewBox="0 0 24 24"
                      role="img"
                      aria-label={link.label}
                    >
                      <path d={SOCIAL_MARKS[link.label]} />
                    </svg>
                  ) : (
                    link.label
                  )}
                </Link>
              ))}
            </nav>
          ) : null}
        </div>
      </div>
    </footer>
  );
}
