import { Icon, iconArrowLeft, iconArrowRight } from "capsomer/react/icons";
import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { BreakableCode } from "~/components/code-text";
import { titleCase } from "@drdustinedwards/site-helpers/text";
import { CARD_MD, CTA_BUTTON } from "~/components/marketing-card";
import { ButtonLink, Link } from "capsomer/react/link";
import { RelatedLinks } from "capsomer/react/related-links";
import "capsomer/related-links.css";
import "~/blog-prose.css";

import { renameRedirect } from "@dustinedwards/site-runtime/url";
import { Picture } from "capsomer/react/picture";
import "capsomer/picture.css";
import { SectionTrail } from "~/components/section-trail";
import { CopyButton } from "capsomer/react/copy";
import { ShareRow } from "capsomer/react/share-row";
import { Toc } from "capsomer/react/toc";
import "capsomer/button.css";
import "capsomer/panel.css";
import "capsomer/status.css";
import "capsomer/copy.css";
import "capsomer/share-row.css";
import "capsomer/toc.css";
import { getDb } from "~/db";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { coverPicture, renderPostBody } from "~/lib/blog/markdown.server";
import {
  getNextPost,
  getBlogPostBySlug,
  getPostLinks,
  getPreviousPost,
  getSlugRedirect,
} from "~/lib/blog/queries.server";
import { blogPostJsonLd, organizationJsonLd, siteUrl } from "~/lib/seo/jsonld";
import { memoRender } from "~/lib/blog/render-memo.server";
import { draftPostContext } from "~/lib/preview-context";
import { pageMeta, safeCanonicalUrl } from "~/lib/seo/meta";

import type { Route } from "./+types/post";
import { POST_TOOL_NOTES } from "~/lib/tools/catalog";
import { MarketingError } from "~/components/error-view";
import { markup } from "capsomer/behavior/trusted-html";

// The author avatar is /favicon.svg, the organization mark organizationJsonLd uses as `logo` (every post's author is "Foxhound"), not a Person image.
export async function loader({ request, params, context }: Route.LoaderArgs) {
  const { env, ctx } = context.get(cloudflareContext);
  const db = getDb(env);
  // Carrel's preview renders its draft here, in-process (workers/app.ts); no request from outside sets it.
  const post = context.get(draftPostContext) ?? (await getBlogPostBySlug(db, params.slug));
  if (!post) {
    // A post Carrel renamed keeps its old address (blog_slug_redirects).
    const moved = await renameRedirect(request, {
      prefix: "/blog/",
      renames: (slug) => getSlugRedirect(db, slug),
    });
    if (moved) throw moved;
    throw new Response("Not found", { status: 404 });
  }

  const [{ html, toc, version }, cover, share, previous, next, related] = await Promise.all([
    // A Carrel preview renders its draft as it is; a published post reads the render another data center stored.
    context.get(draftPostContext)
      ? renderPostBody(db, post.body)
      : memoRender(db, ctx, `blog/${post.slug}`, post.body, env.CF_VERSION_METADATA?.id ?? "", () =>
          renderPostBody(db, post.body),
        ),
    coverPicture(db, post, "content"),
    // The share image Carrel set, read the way the cover is.
    coverPicture(
      db,
      {
        coverImageUrl: post.ogImageUrl,
        coverImageAlt: post.ogImageAlt,
        title: post.title,
      },
      "content",
    ),
    post.publishedAt ? getPreviousPost(db, post.publishedAt, post.id) : Promise.resolve(null),
    post.publishedAt ? getNextPost(db, post.publishedAt, post.id) : Promise.resolve(null),
    getPostLinks(db, post.id),
  ]);

  const url = siteUrl(env);
  return {
    siteUrl: url,
    canonical: safeCanonicalUrl(post.canonicalUrl) ?? `${url}/blog/${post.slug}`,
    post,
    cover,
    share,
    html,
    version,
    toc,
    previous,
    next,
    related,
  };
}

function ogImageUrl(url: string, title: string, description: string | undefined): string {
  const params = new URLSearchParams({ title });
  if (description) params.set("description", description);
  return `${url}/og/blog?${params.toString()}`;
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [{ title: "Blog - Foxhound" }];
  const { post, cover, share, siteUrl: url, canonical } = loaderData;
  const title = post.ogTitle ?? post.title;
  const description = post.ogDescription ?? post.excerpt;
  // The share image, else the cover, each at its real size, else the generated 1200x630 card.
  const card = share ?? cover;
  const image = card
    ? { ...card.original, url: new URL(card.original.url, url).href }
    : {
        url: ogImageUrl(url, title, description),
        width: 1200,
        height: 630,
        type: "image/png",
        alt: title,
      };

  // JSON-LD goes through meta, which React Router escapes: the text comes from Carrel and JSON.stringify leaves `</script>` as it is. organizationJsonLd is emitted in full because parsers do not fetch other pages to resolve an @id.
  return pageMeta(
    loaderData,
    {
      title,
      suffix: " - Foxhound Blog",
      description,
      path: `/blog/${post.slug}`,
      canonical,
      image,
      ogTitle: title,
      ogType: "article",
      noindex: post.noindex,
    },
    (url) => [
      organizationJsonLd(url),
      blogPostJsonLd(url, {
        headline: title,
        description,
        path: `/blog/${post.slug}`,
        imageUrl: image.url,
        // The cover's crops, else the share image's.
        images: (cover?.article.length ? cover.article : (share?.article ?? [])).map((crop) => ({
          url: new URL(crop.url, url).href,
          width: crop.width,
          height: crop.height,
        })),
        datePublished: post.publishedAt?.toISOString() ?? null,
        dateModified: (post.updatedAt ?? post.createdAt).toISOString(),
        authorName: post.author,
      }),
    ],
  );
}

export default function BlogPostPage({ loaderData }: Route.ComponentProps) {
  const { canonical, post, cover, html, version, toc, previous, next, related } = loaderData;

  return (
    <div className="fh-mk-band-wrap">
      <div className="cap-reading-progress" aria-hidden="true" />

      <SectionTrail items={[{ label: "Blog", href: "/blog" }, { label: post.title }]} />

      <div className="fh-post-grid">
        {/* h-entry and e-content mark the post's own text for site-api's webmention hook, which sends only to links inside it. */}
        <article id="blog-post-article" className="h-entry" data-cap-reading>
          {cover ? (
            <div className="fh-post-block">
              <Picture attrs={cover.picture} alt={cover.alt} priority className="fh-mk-cover" />
            </div>
          ) : null}

          {post.tags.length > 0 ? (
            <div className="fh-post-row fh-cap" data-cap-site="foxhound" data-family="amber">
              {post.tags.map((t) => (
                <Link
                  key={t}
                  to={`/blog/tag/${encodeURIComponent(t)}`}
                  className="cap-pill"
                  data-variant="outline"
                >
                  {titleCase(t)}
                </Link>
              ))}
            </div>
          ) : null}

          <div className="fh-post-row-2 fh-mono fh-small fh-quiet">
            <span>{post.author}</span>
          </div>

          <h1 className="fh-post-title fh-page-title fh-semibold fh-text">
            <BreakableCode text={post.title} />
          </h1>
          <p className="fh-post-text fh-product-sub fh-relaxed fh-soft">{post.excerpt}</p>

          <ShareRow url={canonical} title={post.title}>
            <CopyButton
              size="xs"
              {...{ command: "--copy", commandfor: "share-url" }}
              data-island="copy"
              text={canonical}
            >
              Copy link
            </CopyButton>
            <data id="share-url" value={canonical} hidden>
              {canonical}
            </data>
          </ShareRow>

          <Toc items={toc} variant="inline" />

          <div
            className="blog-prose e-content"
            data-context="prose"
            data-render-version={version}
            data-island={html.includes("embed-link") ? "embeds" : undefined}
            dangerouslySetInnerHTML={markup(html)}
          />
          <PostToolNote slug={post.slug} />
        </article>

        <Toc items={toc} variant="sidebar" />
      </div>

      <RelatedLinks
        kind="internal"
        title="Further Reading"
        items={related.map((r) => ({
          href: `/blog/${r.slug}`,
          title: r.title,
        }))}
      />

      {previous || next ? (
        <nav
          aria-label="Adjacent posts"
          className="fh-post-grid-2 fh-cap"
          data-cap-site="foxhound"
          data-family="amber"
        >
          {previous ? (
            <Link to={`/blog/${previous.slug}`} className={`${CARD_MD} fh-hover-group`}>
              <div className="cap-panel-body">
                <div>
                  <div className="fh-post-row-4 fh-mono fh-tiny fh-quiet">
                    <Icon d={iconArrowLeft} className="fh-icon-13 fh-icon-fine fh-post-block-3" />
                    Previous post
                  </div>
                  <div className="fh-post-block-4 fh-item-title fh-medium fh-text">
                    {previous.title}
                  </div>
                </div>
              </div>
            </Link>
          ) : null}
          {next ? (
            <Link to={`/blog/${next.slug}`} className={`fh-post-link ${CARD_MD} fh-hover-group`}>
              <div className="cap-panel-body">
                <div>
                  <div className="fh-mk-kicker fh-mono fh-tiny fh-quiet">
                    Next post{" "}
                    <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-mk-arrow" />
                  </div>
                  <div className="fh-post-block-4 fh-item-title fh-medium fh-text">
                    {next.title}
                  </div>
                </div>
              </div>
            </Link>
          ) : null}
        </nav>
      ) : null}

      <div className="fh-post-wrap fh-cap fh-center" data-cap-site="foxhound" data-family="amber">
        <h2 className="fh-mb-3 fh-feature-title fh-medium fh-text">Run Your Free Stripe Audit</h2>
        <p className="fh-post-wrap-2 fh-item-title fh-relaxed fh-soft">
          See exactly what your account is leaking. Free, no account required.
        </p>
        <ButtonLink
          to="/audit"
          className={`${CTA_BUTTON} fh-hover-group`}
          variant="primary"
          size="lg"
        >
          Start free audit{" "}
          <Icon d={iconArrowRight} className="fh-icon-13 fh-icon-fine fh-mk-arrow" />
        </ButtonLink>
      </div>
    </div>
  );
}

// A 404 or failed read keeps the marketing header and footer.
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return <MarketingError error={error} />;
}

function PostToolNote({ slug }: { slug: string }) {
  const note = POST_TOOL_NOTES[slug];
  const first = note?.links[0];
  const second = note?.links[1];
  if (!note || !first || !second) return null;
  return (
    <p className="fh-post-text fh-body fh-relaxed fh-soft">
      {note.text} <Link to={first.to}>{first.label}</Link> and{" "}
      <Link to={second.to}>{second.label}</Link>.
    </p>
  );
}

export const headers = () => publicPageHeaders();
