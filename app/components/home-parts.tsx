// Pieces of the home page (routes/home.tsx split): the arrow and the billing answer.

import { Icon, iconArrowRight } from "capsomer/react/icons";
import { Link } from "capsomer/react/link";
import { BILLING_FAQ_PARTS } from "~/lib/marketing/home-copy";

export function Arrow() {
  return <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-mk-arrow" />;
}

export const BILLING_ANSWER = (
  <>
    {BILLING_FAQ_PARTS.map((part) =>
      typeof part === "string" ? (
        part
      ) : (
        <Link key={part.to} to={part.to}>
          {part.label}
        </Link>
      ),
    )}
  </>
);

export const H2 = "fh-home-h2 fh-section fh-semibold fh-text";
