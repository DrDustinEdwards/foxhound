import type { ReactNode } from "react";
import { Link } from "capsomer/react/link";

/** The link over a record's heading, back to the list it came from: an arrow and the list's name ("All payments"). One for every record page, so they read alike. */
export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="fh-back fh-small fh-quiet">
      <span aria-hidden="true">&larr;&nbsp;</span>
      {children}
    </Link>
  );
}
