import { ButtonLink, Link } from "capsomer/react/link";

import { CARD_MD } from "~/components/marketing-card";

// Shared close of a public tool: the posts that explain it, and the product that does the real work.

export function ToolReading({ links }: { links: { to: string; label: string }[] }) {
  return (
    <div>
      <h2 className="fh-mb-3 fh-subhead fh-medium fh-text">Related reading</h2>
      <ul className="fh-contact-list">
        {links.map((link) => (
          <li key={link.to}>
            <Link to={link.to}>{link.label}</Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ToolCta({
  title,
  body,
  to,
  label,
}: {
  title: string;
  body: string;
  to: string;
  label: string;
}) {
  return (
    <div className={`${CARD_MD} fh-cap`} data-cap-site="foxhound" data-family="amber">
      <div className="cap-panel-body">
        <h2 className="fh-mb-3 fh-subhead fh-medium fh-text">{title}</h2>
        <p className="fh-mb-5 fh-body fh-relaxed fh-soft">{body}</p>
        <ButtonLink to={to} variant="primary">
          {label}
        </ButtonLink>
      </div>
    </div>
  );
}
