import { Link } from "capsomer/react/link";
import type { ReactNode } from "react";
import "~/auth.css";

// Their own module, so a page that needs only the link and the heading (the connect pages) does not load the sign-in
// card's passkey, Turnstile and auth client code with it.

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
