import { copyright } from "capsomer/behavior/family-footer";
import { useLocation } from "react-router";
import { Link } from "capsomer/react/link";

import { SOCIAL_LINKS } from "~/lib/constants";
import { Wordmark } from "./wordmark";

export const COLUMNS: {
  heading: string;
  links: { to: string; label: string }[];
}[] = [
  {
    heading: "Products",
    links: [
      { to: "/audit", label: "Audit" },
      { to: "/product/recovery", label: "Recovery" },
      { to: "/product/disputes", label: "Disputes" },
      { to: "/product/intelligence", label: "Intelligence" },
    ],
  },
  {
    heading: "Explore",
    links: [
      { to: "/pricing", label: "Pricing" },
      { to: "/demos", label: "Demos" },
      { to: "/features", label: "Features" },
      { to: "/integrations", label: "Integrations" },
    ],
  },
  {
    heading: "Resources",
    links: [
      { to: "/docs", label: "Docs" },
      { to: "/blog", label: "Blog" },
      { to: "/decline-codes", label: "Decline codes" },
      { to: "/tools", label: "Free tools" },
    ],
  },
  {
    heading: "Company",
    links: [
      { to: "/about", label: "About" },
      { to: "/contact", label: "Contact" },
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
      <p className="cap-label fh-mono">{heading}</p>
      <ul className="cap-stack" data-gap="3" aria-label={heading}>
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
          {variant === "marketing" ? null : <span className="fh-footer-mark" aria-hidden />}
          <span className="cap-site-footer-note fh-mono fh-tiny">
            {copyright("Foxhound")}, part of Foxing LLC.
          </span>
          {variant === "marketing" ? (
            <nav
              aria-label="Legal"
              className="cap-site-footer-links fh-mono fh-tiny fh-footer-legal"
              data-links="quiet"
            >
              <Link to="/privacy">Privacy</Link>
              <Link to="/terms">Terms</Link>
            </nav>
          ) : null}
          {bottomLinks ? (
            <nav
              aria-label={bottomLinks.label}
              className="cap-site-footer-links fh-mono fh-tiny"
              data-links="quiet"
            >
              {bottomLinks.links.map((link) => (
                <Link key={link.to} to={link.to}>
                  {variant === "marketing" ? (
                    <svg className="fh-social-mark" role="img" aria-label={link.label}>
                      <use href={`/social-marks.svg#${link.label}`} />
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
