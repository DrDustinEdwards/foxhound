import { SectionTrail } from "~/components/section-trail";

// The one title block every public page opens with (pricing, products, demos, docs and its guides, features, about, contact, the blog and its archive and tags, decline codes). Same 1080px container, left aligned, same top spacing, same 2rem title, and no entrance animation, so the heading sits in the same place on every page. A page whose body is a reading column puts that body in .fh-mk-body below it, which lines the column up under the title. The subtext clamps at 560px. title is ReactNode so a page can embed an accent span. aside sits at the right of the title row (the blog's "All articles" link). The legal pages' title is Capsomer's LegalDoc, set into the same container by .fh-legal.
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
      <h1 className="fh-mk-heading fh-page-title fh-medium fh-text">{title}</h1>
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
