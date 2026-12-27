// Blog public reads; writes go through admin-queries.server.ts. The blog tables are global (no account_id).

import { and, asc, desc, eq, gt, lt, or, sql } from "drizzle-orm";
import { inList } from "@dustinedwards/site-runtime/d1";

import type { Db } from "~/db";
import { blogPostLinks, blogPosts, blogSlugRedirects } from "~/db";

export interface BlogPostSummary {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  coverImageUrl: string | null;
  coverImageAlt: string | null;
  publishedAt: Date | null;
  updatedAt: Date | null;
  author: string;
  tags: string[];
  featured: boolean;
}

export interface BlogPost extends BlogPostSummary {
  body: string;
  createdAt: Date;
  published: boolean;
  ogTitle: string | null;
  ogDescription: string | null;
  canonicalUrl: string | null;
  ogImageUrl: string | null;
  ogImageAlt: string | null;
  noindex: boolean;
  showUpdatedAt: boolean;
  showPublishedAt: boolean;
}

// No body: only getBlogPostBySlug selects the full row.
const SUMMARY_COLUMNS = {
  id: blogPosts.id,
  slug: blogPosts.slug,
  title: blogPosts.title,
  excerpt: blogPosts.excerpt,
  coverImageUrl: blogPosts.coverImageUrl,
  coverImageAlt: blogPosts.coverImageAlt,
  publishedAt: blogPosts.publishedAt,
  updatedAt: blogPosts.updatedAt,
  author: blogPosts.author,
  tags: blogPosts.tags,
  featured: blogPosts.featured,
};

type SummaryRow = Omit<BlogPostSummary, "tags"> & {
  tags: string[] | null;
};

function toSummary(r: SummaryRow): BlogPostSummary {
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    excerpt: r.excerpt,
    coverImageUrl: r.coverImageUrl,
    coverImageAlt: r.coverImageAlt,
    publishedAt: r.publishedAt,
    updatedAt: r.updatedAt,
    author: r.author,
    tags: r.tags ?? [],
    featured: r.featured,
  };
}

/** Newest first. */
export async function listLivePosts(db: Db, limit?: number): Promise<BlogPostSummary[]> {
  const base = db
    .select(SUMMARY_COLUMNS)
    .from(blogPosts)
    .where(eq(blogPosts.published, true))
    .orderBy(desc(blogPosts.publishedAt));
  const rows = typeof limit === "number" ? await base.limit(limit) : await base;
  return rows.map(toSummary);
}

/**
 * Tags with at least one published post, so no archive filter chip leads to an empty page. The sitemap and llms.txt
 * still use the full CANONICAL_TAGS.
 */
export async function getPublishedTagSet(db: Db): Promise<string[]> {
  const rows = await db
    .select({ tags: blogPosts.tags })
    .from(blogPosts)
    .where(eq(blogPosts.published, true));
  const seen = new Set<string>();
  for (const row of rows) {
    for (const tag of row.tags ?? []) seen.add(tag);
  }
  return [...seen];
}

/**
 * Every published post, newest first.
 */
export async function getAllPublishedPosts(
  db: Db,
  { indexedOnly = false } = {},
): Promise<BlogPostSummary[]> {
  const rows = await db
    .select(SUMMARY_COLUMNS)
    .from(blogPosts)
    .where(
      indexedOnly
        ? and(eq(blogPosts.published, true), eq(blogPosts.noindex, false))
        : eq(blogPosts.published, true),
    )
    .orderBy(desc(blogPosts.publishedAt));
  return rows.map(toSummary);
}

/**
 * Newest first, filtered in SQL over the JSON tags column.
 */
export async function getPublishedPostsByTag(db: Db, tag: string): Promise<BlogPostSummary[]> {
  const rows = await db
    .select(SUMMARY_COLUMNS)
    .from(blogPosts)
    .where(
      and(
        eq(blogPosts.published, true),
        sql`EXISTS (SELECT 1 FROM json_each(${blogPosts.tags}) WHERE value = ${tag})`,
      ),
    )
    .orderBy(desc(blogPosts.publishedAt));
  return rows.map(toSummary);
}

export async function getFeaturedPost(db: Db): Promise<BlogPostSummary | null> {
  const rows = await db
    .select(SUMMARY_COLUMNS)
    .from(blogPosts)
    .where(and(eq(blogPosts.published, true), eq(blogPosts.featured, true)))
    .orderBy(desc(blogPosts.publishedAt))
    .limit(1);
  return rows[0] ? toSummary(rows[0]) : null;
}

/**
 * Returned in the order `slugs` gives (an editorial sort). Missing slugs are skipped.
 */
export async function getPostsBySlug(db: Db, slugs: string[]): Promise<BlogPostSummary[]> {
  if (slugs.length === 0) return [];
  const rows = await db
    .select(SUMMARY_COLUMNS)
    .from(blogPosts)
    .where(and(eq(blogPosts.published, true), inList(blogPosts.slug, slugs)));
  const bySlug = new Map(rows.map((r) => [r.slug, toSummary(r)]));
  return slugs.flatMap((s) => {
    const p = bySlug.get(s);
    return p ? [p] : [];
  });
}

export async function getBlogPostBySlug(db: Db, slug: string): Promise<BlogPost | null> {
  const rows = await db
    .select()
    .from(blogPosts)
    .where(and(eq(blogPosts.slug, slug), eq(blogPosts.published, true)))
    .limit(1);
  return rows[0] ? toPost(rows[0]) : null;
}

/**
 * The stored row, or Carrel's draft in its place.
 */
export function toPost(r: typeof blogPosts.$inferSelect): BlogPost {
  return {
    ...toSummary(r),
    body: r.body,
    createdAt: r.createdAt,
    published: r.published,
    ogTitle: r.ogTitle,
    ogDescription: r.ogDescription,
    canonicalUrl: r.canonicalUrl,
    ogImageUrl: r.ogImageUrl,
    ogImageAlt: r.ogImageAlt,
    noindex: r.noindex,
    showUpdatedAt: r.showUpdatedAt,
    showPublishedAt: r.showPublishedAt,
  };
}

/**
 * A renamed post's new slug, or null.
 */
export async function getSlugRedirect(db: Db, slug: string): Promise<string | null> {
  const rows = await db
    .select({ toSlug: blogSlugRedirects.toSlug })
    .from(blogSlugRedirects)
    .where(eq(blogSlugRedirects.fromSlug, slug))
    .limit(1);
  return rows[0]?.toSlug ?? null;
}

/** The neighbor in publish order, or null at that end. */
async function getAdjacentPost(
  db: Db,
  publishedAt: Date,
  postId: string,
  direction: "before" | "after",
): Promise<BlogPostSummary | null> {
  const before = direction === "before";
  const beyond = before ? lt : gt;
  const order = before ? desc : asc;
  const rows = await db
    .select(SUMMARY_COLUMNS)
    .from(blogPosts)
    .where(
      and(
        eq(blogPosts.published, true),
        or(
          beyond(blogPosts.publishedAt, publishedAt),
          and(eq(blogPosts.publishedAt, publishedAt), beyond(blogPosts.id, postId)),
        ),
      ),
    )
    .orderBy(order(blogPosts.publishedAt), order(blogPosts.id))
    .limit(1);
  return rows[0] ? toSummary(rows[0]) : null;
}

export function getPreviousPost(
  db: Db,
  publishedAt: Date,
  postId: string,
): Promise<BlogPostSummary | null> {
  return getAdjacentPost(db, publishedAt, postId, "before");
}

export function getNextPost(
  db: Db,
  publishedAt: Date,
  postId: string,
): Promise<BlogPostSummary | null> {
  return getAdjacentPost(db, publishedAt, postId, "after");
}

/** "Further reading" links, in editor-set order. */
export async function getPostLinks(db: Db, postId: string): Promise<BlogPostSummary[]> {
  const rows = await db
    .select(SUMMARY_COLUMNS)
    .from(blogPostLinks)
    .innerJoin(blogPosts, eq(blogPosts.id, blogPostLinks.targetId))
    .where(and(eq(blogPostLinks.sourceId, postId), eq(blogPosts.published, true)))
    .orderBy(asc(blogPostLinks.position));
  return rows.map(toSummary);
}

/**
 * For `::postlink[slug]`. Published posts only; the renderer handles an unresolved slug.
 */
export async function resolvePostLink(
  db: Db,
  slug: string,
): Promise<{ slug: string; title: string } | null> {
  const rows = await db
    .select({ slug: blogPosts.slug, title: blogPosts.title })
    .from(blogPosts)
    .where(and(eq(blogPosts.slug, slug), eq(blogPosts.published, true)))
    .limit(1);
  return rows[0] ?? null;
}
