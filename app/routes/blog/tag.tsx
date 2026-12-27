import { publicPageHeaders } from "@dustinedwards/site-runtime/edge-cache";
import { plural } from "@drdustinedwards/site-helpers/text";
import { BlogPostRows } from "~/components/blog/blog-post-card";
import { getDb } from "~/db";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { labelForTag } from "~/lib/blog/tags";
import { getPublishedPostsByTag, getPublishedTagSet } from "~/lib/blog/queries.server";
import { siteUrl } from "~/lib/seo/jsonld";
import { pageMeta } from "~/lib/seo/meta";

import "capsomer/panel.css";
import "capsomer/status.css";
// Capsomer's tokens and the amber family, imported so the page is whole under any layout.
import "~/site-header.css";

import type { Route } from "./+types/tag";
import { MarketingPageHeader } from "~/components/marketing-page-header";
import "~/blog-index.css";

// An unknown tag 404s rather than answering 200 with an empty archive. The gate is the published tag set, the one llms.txt and the archive pills read.
export async function loader({ params, context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const db = getDb(env);
  const tag = params.tag;
  const tagSet = await getPublishedTagSet(db);
  if (!tagSet.includes(tag)) {
    throw new Response("Not found", { status: 404 });
  }
  const posts = await getPublishedPostsByTag(db, tag);
  return { siteUrl: siteUrl(env), tag, posts };
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [{ title: "Blog - Foxhound" }];
  const label = labelForTag(loaderData.tag);
  return pageMeta(loaderData, {
    title: label,
    suffix: " - Foxhound Blog",
    description: `Every Foxhound blog guide on ${label}, written for Stripe merchants: what goes wrong, why, and the steps to fix it.`,
    path: `/blog/tag/${loaderData.tag}`,
    pageType: "CollectionPage",
  });
}

// The empty line is only for a post unpublished between the loader's two reads.
export default function BlogTagPage({ loaderData }: Route.ComponentProps) {
  const { tag, posts } = loaderData;
  const label = labelForTag(tag);

  return (
    // div, not main: marketing.tsx renders the page's main landmark.
    <div className="fh-cap" data-cap-site="foxhound" data-family="amber">
      <MarketingPageHeader
        title={label}
        subtext={plural(posts.length, "article")}
        trail={[{ label: "Blog", href: "/blog" }, { label }]}
      />
      <div className="fh-mk-body fh-mk-body-wide">
        {posts.length === 0 ? (
          <p className="fh-body fh-soft">No articles tagged {label} yet.</p>
        ) : (
          <BlogPostRows posts={posts} level={2} />
        )}
      </div>
    </div>
  );
}

export const headers = () => publicPageHeaders();
