import { pageMeta } from "~/lib/seo/meta";
import { Icon, iconArrowRight } from "capsomer/react/icons";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { titleCase } from "@drdustinedwards/site-helpers/text";
import { Link, ButtonLink } from "capsomer/react/link";
import { formatDate } from "capsomer/behavior/time";

import { MarketingPageHeader } from "~/components/marketing-page-header";
import { Picture } from "capsomer/react/picture";
import "capsomer/picture.css";
import { PostRows } from "~/components/blog/post-rows";
import { getDb } from "~/db";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { coverPicture } from "~/lib/blog/markdown.server";
import {
  getFeaturedPost,
  getPostsBySlug,
  getPublishedTagSet,
  listLivePosts,
  type BlogPostSummary,
} from "~/lib/blog/queries.server";
import { SECTIONS, type BlogSectionConfig } from "~/lib/blog/sections";
import { siteUrl } from "~/lib/seo/jsonld";

import "capsomer/button.css";
import "capsomer/status.css";
// Capsomer's tokens and the amber family (capbase layer), which the panel, the button, the pill and the accent text read. The site header loads the same file; importing it here keeps the page whole under any layout.
import "~/site-header.css";

import type { Route } from "./+types/index";
import "~/blog-index.css";
import "~/board.css";

// A featured-post hero, four curated topic sections in order with label, description and See all, and a "latest" strip of non-featured posts (1080px header, 1280px bands). Post cards are the panel, the tag is the outline pill, Read the guide the primary button; every text link is a 24px target. A section renders whenever any of its curated slugs resolve and shows only when a published post carries its tag, from getPublishedTagSet (the one derivation llms.txt and the archive read), so See all never leads to an empty or missing tag page; the posts.length > 0 floor keeps a zero-card section from rendering.

export function meta({ loaderData }: Route.MetaArgs) {
  return pageMeta(loaderData, {
    title: "Stripe payment recovery and dispute guides",
    description:
      "Guides on Stripe payment recovery, dispute handling, and subscription intelligence.",
    path: "/blog",
    pageType: "CollectionPage",
  });
}

export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const db = getDb(env);
  const allSectionSlugs = SECTIONS.flatMap((s) => s.slugs);

  const [featured, latest8, sectionPosts, tagSet] = await Promise.all([
    getFeaturedPost(db),
    listLivePosts(db, 8),
    getPostsBySlug(db, allSectionSlugs),
    getPublishedTagSet(db),
  ]);

  const bySlug = new Map(sectionPosts.map((p) => [p.slug, p]));
  const publishedTags = new Set(tagSet);
  const sections = SECTIONS.map((section) => {
    return {
      section,
      posts: section.slugs.flatMap((slug) => bySlug.get(slug) ?? []),
    };
  }).filter((s) => s.posts.length > 0 && publishedTags.has(sectionTag(s.section)));

  const latest = latest8.filter((p) => p.slug !== featured?.slug).slice(0, 4);

  const cover = featured ? await coverPicture(db, featured, "featured") : null;

  return { siteUrl: siteUrl(env), featured, cover, sections, latest };
}

/** The tag a section's See all opens. */
function sectionTag(section: BlogSectionConfig): string {
  return section.tagHref.slice(section.tagHref.lastIndexOf("/") + 1);
}

export default function BlogIndexPage({ loaderData }: Route.ComponentProps) {
  const { featured, cover, sections, latest } = loaderData;
  const hasAnyContent = Boolean(featured) || sections.length > 0 || latest.length > 0;

  return (
    // Capsomer's amber family with Foxhound's own neutrals (.fh-cap, as the site
    // header, /products and /docs); the focus ring reads the family's ring.
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader
        title="Blog"
        aside={
          <Link to="/blog/archive" className="fh-blog-link fh-hover-group fh-mono fh-copy fh-quiet">
            All articles <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-mk-arrow" />
          </Link>
        }
      />

      {featured ? <BlogHero post={featured} cover={cover} /> : null}

      {sections.map(({ section, posts }) => (
        <BlogSection key={section.id} section={section} posts={posts} />
      ))}

      {latest.length > 0 ? <BlogLatestStrip posts={latest} /> : null}

      {!hasAnyContent ? (
        <div className="fh-blog-wrap-2 fh-center">
          <p className="fh-body fh-soft">Nothing published yet.</p>
        </div>
      ) : null}
    </div>
  );
}

function BlogHero({
  post,
  cover,
}: {
  post: BlogPostSummary;
  cover: Route.ComponentProps["loaderData"]["cover"];
}) {
  return (
    <section className="fh-blog-feature">
      <div className="fh-board fh-blog-grid" data-cover={cover ? "" : undefined}>
        <div>
          <div className="cap-cluster fh-mono fh-copy fh-quiet" data-gap="3">
            {post.tags[0] ? (
              <Link
                to={`/blog/tag/${encodeURIComponent(post.tags[0])}`}
                className="cap-pill"
                data-variant="outline"
              >
                {titleCase(post.tags[0])}
              </Link>
            ) : null}
          </div>
          <h2 className="fh-blog-title fh-bold fh-text">
            <Link to={`/blog/${post.slug}`} className="fh-blog-link-3 fh-text">
              {post.title}
            </Link>
          </h2>
          <p className="fh-blog-text fh-body fh-relaxed fh-soft">{post.excerpt}</p>
          {/* Wrapped so the spacing above is the page's, not a class on the button. */}
          <div className="fh-mt-6">
            <ButtonLink
              to={`/blog/${post.slug}`}
              className="fh-hover-group"
              variant="primary"
              size="lg"
            >
              Read the guide
              <Icon
                d={iconArrowRight}
                className="fh-icon-13 fh-icon-fine fh-mk-arrow"
                data-icon="end"
              />
            </ButtonLink>
          </div>
        </div>
        {cover ? (
          <Link to={`/blog/${post.slug}`} className="fh-blog-link-4 fh-line">
            <Picture attrs={cover.picture} alt={cover.alt} priority className="fh-mk-cover" />
          </Link>
        ) : (
          <dl className="fh-blog-facts fh-mono fh-caption">
            <div>
              <dt className="fh-soft">By</dt>
              <dd>{post.author}</dd>
            </div>
            {post.updatedAt || post.publishedAt ? (
              <div>
                <dt className="fh-soft">{post.updatedAt ? "Updated" : "Published"}</dt>
                <dd>{formatDate(post.updatedAt ?? post.publishedAt, { style: "medium" })}</dd>
              </div>
            ) : null}
          </dl>
        )}
      </div>
    </section>
  );
}

function BlogSection({ section, posts }: { section: BlogSectionConfig; posts: BlogPostSummary[] }) {
  return (
    <section className="fh-mk-wide">
      <div className="fh-mk-ruled">
        <div className="cap-stack" data-gap="4">
          <div>
            <h2 className="fh-section fh-semibold fh-text">{section.label}</h2>
            <p className="fh-blog-text-2 fh-copy fh-soft">{section.description}</p>
          </div>
          <Link to={section.tagHref} className="fh-blog-link-5 fh-hover-group fh-nowrap fh-copy">
            See all <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-mk-arrow" />
          </Link>
        </div>
        <PostRows posts={posts} />
      </div>
    </section>
  );
}

function BlogLatestStrip({ posts }: { posts: BlogPostSummary[] }) {
  return (
    <section className="fh-mk-wide">
      <div className="fh-mk-ruled">
        <h2 className="fh-section fh-semibold fh-text">Latest</h2>
        <PostRows posts={posts} tags />
      </div>
    </section>
  );
}

export const headers = () => publicPageHeaders();
