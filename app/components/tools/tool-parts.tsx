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

/** A native select in Capsomer's field markup; ids are `${idPrefix}-${name}`. */
export function SelectField({
  idPrefix,
  name,
  label,
  defaultValue,
  options,
}: {
  idPrefix: string;
  name: string;
  label: string;
  defaultValue: string;
  options: { value: string; label: string }[];
}) {
  const id = `${idPrefix}-${name}`;
  return (
    <div className="cap-field">
      <label className="cap-field-label" htmlFor={id}>
        {label}
      </label>
      <div className="cap-select-wrap" data-cap="select" data-native="">
        <select id={id} className="cap-select" name={name} defaultValue={defaultValue}>
          {options.map((option) => (
            <option key={option.value || "empty"} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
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
