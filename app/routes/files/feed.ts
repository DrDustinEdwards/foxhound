import { rssDocument } from "@drdustinedwards/site-helpers/feeds";

import { getDb } from "~/db";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { getAllPublishedPosts } from "~/lib/blog/queries.server";
import { siteUrl } from "~/lib/seo/jsonld";
import { SUPPORT_EMAIL } from "~/lib/constants";

import type { Route } from "./+types/feed";

export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const url = siteUrl(env);
  const db = getDb(env);

  const posts = await getAllPublishedPosts(db);

  // lastBuildDate is when a post last published, never this request's time. Posts come newest first.

  const newestPublishedAt = posts.find((post) => post.publishedAt)?.publishedAt;

  const rss = rssDocument({
    title: "Foxhound Blog",
    link: `${url}/blog`,
    description:
      "Guides on Stripe payment recovery, dispute handling, and subscription intelligence.",
    selfUrl: `${url}/feed.rss`,
    origin: url,
    itemPath: "/blog",
    lastBuildDate: newestPublishedAt,
    image: { url: `${url}/icon-512.png`, title: "Foxhound Blog", link: `${url}/blog` },
    posts: posts.map((post) => ({
      slug: post.slug,
      title: post.title,
      html: null,
      description: post.excerpt,
      publishAt: post.publishedAt,
      tags: post.tags,
      author: `${SUPPORT_EMAIL} (${post.author})`,
    })),
  });

  return new Response(rss, {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
    },
  });
}
