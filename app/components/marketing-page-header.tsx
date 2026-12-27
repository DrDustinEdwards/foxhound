import { SectionTrail } from "~/components/section-trail";

// The title block every public page opens with, in the same place on every page: a 1080px
// container, a 2rem title and no entrance animation. A reading-column body goes in .fh-mk-body
// below it, which lines the column up under the title. aside sits at the right of the title row.
export function MarketingPageHeader({
  title,
  subtext,
  trail,
  aside,
}: {
  title: React.ReactNode;
  subtext?: React.ReactNode;
  /** A page inside a section shows its trail above the title (SectionTrail). */
  trail?: { label: string; href?: string }[];
  aside?: React.ReactNode;
}) {
  const text = (
    <div>
      <h1 className="fh-mk-heading fh-page-title fh-semibold fh-text">{title}</h1>
      {subtext ? <p className="fh-mk-measure fh-subhead fh-relaxed fh-soft">{subtext}</p> : null}
    </div>
  );
  return (
    <div className="fh-mkhead-wrap">
      {trail ? <SectionTrail items={trail} className="fh-mb-6" /> : null}
      {aside ? (
        <div className="fh-mkhead-row">
          {text}
          {aside}
        </div>
      ) : (
        text
      )}
    </div>
  );
}
