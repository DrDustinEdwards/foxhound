import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { slugify } from "@drdustinedwards/site-helpers/slug";

import { DocBlocks } from "~/components/docs/doc-blocks";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { getDocGuide } from "~/lib/marketing/docs-content";
import { siteUrl, techArticleJsonLd } from "~/lib/seo/jsonld";
import { marketingMeta } from "~/lib/seo/meta";

import "capsomer/banner.css";
import "capsomer/panel.css";
import "capsomer/status.css";
import "capsomer/table.css";
// Capsomer's tokens and the amber family (capbase layer), which every part on
// this page reads. The site header loads the same file; importing it here keeps
// the page whole under any layout (as /docs does).
import "~/site-header.css";

import type { Route } from "./+types/page";
import { jsonLd } from "@drdustinedwards/site-helpers/schema";
import "~/docs.css";

// The five docs guides on one :slug route: the 760px column with px-6 and py-16, the breadcrumb, the page heading, the Contents card (a body-only panel) with "Part N." links in two columns from sm, and each Part's h2. Content is app/lib/marketing/docs-content.ts. The page heading is the guide's own ("Platform setup", "Recovery sequences"), which differs from the /docs card's title; the breadcrumb keeps the card's short title. Ids are generated from Foxhound's section headings. The wrapper is a div: the marketing layout already renders the page's one <main>.

export function loader({ params, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const guide = getDocGuide(params.slug);
  if (!guide) {
    throw new Response("Not found", { status: 404 });
  }
  return { siteUrl: siteUrl(env), guide };
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [{ title: "Docs - Foxhound" }];
  const { guide, siteUrl: url } = loaderData;
  // JSON-LD: one block, an array of two. The headline is the same value the h1 renders, so the two cannot drift.
  return [
    ...marketingMeta({
      title: guide.title,
      suffix: " - Foxhound docs",
      description: guide.description,
      path: `/docs/${guide.slug}`,
      siteUrl: url,
    }),
    jsonLd(
      techArticleJsonLd(url, {
        headline: guide.heading,
        description: guide.description,
        path: `/docs/${guide.slug}`,
        datePublished: guide.datePublished,
      }),
    ),
  ];
}

export default function DocGuidePage({ loaderData }: Route.ComponentProps) {
  const { guide } = loaderData;
  const sectionIds = guide.sections.map((section) => slugify(section.heading));

  return (
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader
        title={guide.heading}
        trail={[{ label: "Docs", href: "/docs" }, { label: guide.title }]}
      />
      <div className="fh-mk-body">
        {guide.sections.length > 1 ? (
          <nav aria-label="Contents" className="fh-doc-nav cap-panel">
            <div className="cap-panel-body">
              <div>
                <ol className="fh-mk-grid-2">
                  {guide.sections.map((section, i) => (
                    <li key={section.heading} className="fh-doc-item fh-small">
                      <a href={`#${sectionIds[i]}`}>
                        Part {i + 1}. {section.heading}
                      </a>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </nav>
        ) : null}

        {guide.sections.map((section, i) => (
          <section key={section.heading}>
            <h2 id={sectionIds[i]} className="fh-doc-title fh-title fh-medium fh-text">
              {section.heading}
            </h2>
            <DocBlocks blocks={section.body} />
          </section>
        ))}
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
