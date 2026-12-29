import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { plural } from "@drdustinedwards/site-helpers/text";
import { Link } from "capsomer/react/link";

import { getDb } from "~/db";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import {
  getAllPublishedPosts,
  getPublishedPostsByTag,
  getPublishedTagSet,
} from "~/lib/blog/queries.server";
import { CANONICAL_TAGS, labelForTag } from "~/lib/blog/tags";
import { siteUrl } from "~/lib/seo/jsonld";
import { pageMeta } from "~/lib/seo/meta";

import type { Route } from "./+types/archive";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import "capsomer/chips.css";
import "~/blog-index.css";

// CANONICAL_TAGS stays the full list (sitemap and llms.txt enumerate it), but a pill renders only for a tag with a published post.

export function meta({ loaderData }: Route.MetaArgs) {
  const label = loaderData?.activeTag ? labelForTag(loaderData.activeTag) : null;
  return pageMeta(loaderData, {
    title: label ?? "All Articles",
    suffix: " - Foxhound Blog",
    description: label
      ? `Every Foxhound blog article on ${label}, with practical steps for Stripe merchants who want to keep more of their revenue.`
      : "Every published Foxhound guide on Stripe failed payment recovery, disputes and chargebacks, decline codes, and subscription churn, in one list.",
    path: loaderData?.activeTag ? `/blog/archive?tag=${loaderData.activeTag}` : "/blog/archive",
    pageType: "CollectionPage",
    noindex: Boolean(loaderData?.activeTag),
  });
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const db = getDb(env);
  const tag = new URL(request.url).searchParams.get("tag");
  const activeTag = tag && (CANONICAL_TAGS as readonly string[]).includes(tag) ? tag : null;
  const [posts, tagsWithPosts] = await Promise.all([
    activeTag ? getPublishedPostsByTag(db, activeTag) : getAllPublishedPosts(db),
    getPublishedTagSet(db),
  ]);
  const withPosts = new Set(tagsWithPosts);
  const visibleTags = CANONICAL_TAGS.filter((t) => withPosts.has(t));
  return { siteUrl: siteUrl(env), posts, activeTag, visibleTags };
}

export default function BlogArchivePage({ loaderData }: Route.ComponentProps) {
  const { posts, activeTag, visibleTags } = loaderData;
  const activeLabel = activeTag ? labelForTag(activeTag) : "All Articles";

  return (
    <div>
      <MarketingPageHeader
        title={activeLabel}
        subtext={plural(posts.length, "article")}
        trail={[{ label: "Blog", href: "/blog" }, { label: activeLabel }]}
      />
      <div className="fh-mk-body fh-mk-body-wide">
        <nav
          aria-label="Filter articles by tag"
          className="fh-archive-nav fh-cap"
          data-cap-site="foxhound"
          data-family="amber"
        >
          <ul className="fh-mk-chips cap-chips" data-variant="solid">
            <li>
              <Link
                to="/blog/archive"
                className="cap-chip"
                aria-current={activeTag ? undefined : "true"}
              >
                All
              </Link>
            </li>
            {visibleTags.map((t) => (
              <li key={t}>
                <Link
                  to={`/blog/archive?tag=${t}`}
                  className="cap-chip"
                  aria-current={activeTag === t ? "true" : undefined}
                >
                  {labelForTag(t)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        {posts.length === 0 ? (
          <p className="fh-archive-text-2 fh-soft">No articles found.</p>
        ) : (
          <div className="fh-archive-col">
            {posts.map((post) => (
              <Link
                key={post.slug}
                to={`/blog/${post.slug}`}
                className="fh-archive-link fh-hover-group"
              >
                <div className="cap-grow">
                  <p className="fh-archive-text-3 fh-semibold fh-text">{post.title}</p>
                  <p className="fh-archive-text-4 fh-soft">{post.excerpt}</p>
                </div>
                {!activeTag && post.tags[0] ? (
                  <span className="fh-archive-topic fh-small fh-soft fh-nowrap">
                    {labelForTag(post.tags[0])}
                  </span>
                ) : null}
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
