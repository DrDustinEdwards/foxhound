import { Link } from "capsomer/react/link";
import type { ReactNode } from "react";

import { Wordmark } from "./wordmark";

import "capsomer/button.css";
import "~/site-header.css";
import "~/auth.css";

// Their own module, so a page that needs only the frame, the link or the heading (the invite and connect pages) does not
// load auth-card.tsx's passkey, Turnstile and auth client code with it.

/** The frame: one plain column with the wordmark, linking home, over it. These pages have no site header. */
export function AuthCard({ children }: { children: ReactNode }) {
  return (
    <div className="fh-auth-screen">
      <div
        className="fh-auth-card fh-cap"
        data-cap-site="foxhound"
        data-family="amber"
        data-auth-card=""
      >
        <a href="/" aria-label="Foxhound home" className="fh-auth-home">
          <span aria-hidden>
            <Wordmark />
          </span>
        </a>
        {children}
      </div>
    </div>
  );
}

/** A small text link (Capsomer's link system, capsomer/links.css), 24px tall
 *  as a target. */
export function AuthLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="fh-auth-link">
      {children}
    </Link>
  );
}

/** The one heading of the sign-in and connect pages. */
export function AuthHeading({ title, subtitle }: { title: string; subtitle?: ReactNode }) {
  return (
    <>
      <h1 className="fh-auth-title fh-semibold fh-text">{title}</h1>
      {subtitle ? <p className="fh-auth-lede fh-copy fh-quiet">{subtitle}</p> : null}
    </>
  );
}
