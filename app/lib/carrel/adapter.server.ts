import {
  NotFoundError,
  orderAndPage,
  RefusedError,
  VersionConflictError,
  type ContentDoc,
  type SiteAdapter,
  type WriteResult,
} from "@dustinedwards/site-api";
import { SEARCH_FIELDS } from "@dustinedwards/site-api/frontmatter";
import { RENDER_VERSION } from "@drdustinedwards/site-helpers/render/nomath";
import { eq } from "drizzle-orm";
import { blogPosts, type Db } from "~/db";
import {
  createBlogPost,
  deleteBlogPost,
  renamePost,
  setPublished,
  setTrashed,
  updatePostWithVersion,
} from "~/lib/blog/admin-queries.server";
import { isSlug, uniqueSlug } from "@drdustinedwards/site-helpers/slug";

import { serializePostSource, type PostSource } from "./source";
import {
  CARREL_SITE,
  type Actor,
  type Post,
  type PostRow,
  versionOf,
  summary,
  ORDER,
  listed,
  postSourceOf,
  parse,
  keepSlug,
  postNotTrashed,
  houndFieldsOf,
} from "./post-model.server";
import { findBacklinks, listPostRevisions, revisionSourceOf } from "./post-reads.server";
import { renderPreview, type RenderDocument } from "./post-preview.server";

// The Carrel site adapter over Foxhound's blog. Posts live in D1 (blog_posts,
// blog_post_versions) and are edited in Carrel; the adapter writes through
// admin-queries, the one write path.

/**
 * `renderDocument` draws the preview through the post's own route; the cron has
 * none.
 */
export function carrelAdapter(
  db: Db,
  options: { renderDocument?: RenderDocument } = {},
): SiteAdapter {
  async function load(id: string): Promise<Post | null> {
    const rows = await db.select().from(blogPosts).where(eq(blogPosts.id, id)).limit(1);
    const row = rows[0];
    if (!row) return null;
    return { row, version: await versionOf(row) };
  }

  /**
   * The post, if `expectedVersion` is its version. With no post at all: `missing`
   * (a NotFoundError unless the caller says otherwise).
   */
  async function held(
    id: string,
    expectedVersion: string,
    missing: () => Error = () => new NotFoundError(),
  ): Promise<Post> {
    const post = await load(id);
    if (!post) throw missing();
    if (post.version !== expectedVersion) throw new VersionConflictError(post.version);
    return post;
  }

  /** `held`, where a post that is gone reads as a version conflict (a write against a stale view). */
  const mustMatch = (id: string, expectedVersion: string) =>
    held(id, expectedVersion, () => new VersionConflictError(null));

  async function writeResult(id: string, changeId: string): Promise<WriteResult> {
    const post = await load(id);
    if (!post) throw new NotFoundError();
    const { status, version } = summary(post);
    return { id, version: version!, status, changeId };
  }

  /** Create or update from a source. expectedVersion null means create. */
  async function save(
    id: string,
    source: string,
    expectedVersion: string | null,
    changeId: string,
    actor?: Actor,
  ) {
    // Version checks come BEFORE parsing, so a stale or mismatched write is a
    // 409 whatever its body holds (the conformance suite sends one with a body
    // that is not a valid post).
    if (expectedVersion === null) {
      const existing = await load(id);
      if (existing) throw new VersionConflictError(existing.version);
      const post = parse(source);
      const slug =
        post.slug ??
        (await uniqueSlug(post.title, {
          fallback: "post",
          max: 80,
          taken: async (candidate) =>
            (
              await db
                .select({ id: blogPosts.id })
                .from(blogPosts)
                .where(eq(blogPosts.slug, candidate))
                .limit(1)
            ).length > 0,
        }));
      await createBlogPost(db, {
        id,
        title: post.title,
        slug,
        excerpt: post.excerpt,
        body: post.body,
        author: post.author,
        tags: post.tags,
        featured: post.featured,
        ogTitle: post.searchTitle,
        ogDescription: post.description,
        canonicalUrl: post.canonical,
        ogImageUrl: post.image,
        ogImageAlt: post.imageAlt,
        noindex: post.noindex,
      });
      return;
    }
    const { row: current } = await mustMatch(id, expectedVersion);
    await writeSource(current, parse(source), changeId, actor);
  }

  async function writeSource(current: PostRow, post: PostSource, changeId: string, actor?: Actor) {
    keepSlug(post, current);
    const saved = await updatePostWithVersion(
      db,
      current.id,
      actor?.name ?? `carrel:${changeId}`,
      current.updatedAt,
      houndFieldsOf(post, current),
    );
    if (!saved) throw new VersionConflictError((await load(current.id))?.version ?? null);
  }

  return {
    site: { ...CARREL_SITE },

    content: {
      filters: ["kind", "tag", "author", "published"],
      postFields: ["excerpt"],
      publishedAtSettable: true,
      // The blog post head renders all of them. With no share image the card is
      // the cover, else the generated card.
      searchFields: SEARCH_FIELDS,

      async list(query) {
        // The status filters before the page is cut.
        const matching = (await db.select().from(blogPosts))
          .filter((row) => listed(row, query))
          .map((row) => ({ row }))
          .filter(
            ({ row }) => !query.status || summary({ row, version: "" }).status === query.status,
          );
        const { page, ...rest } = orderAndPage(matching, query, ORDER);
        const items = await Promise.all(
          page.map(async ({ row }) => summary({ row, version: await versionOf(row) })),
        );
        return { items, ...rest };
      },

      async get(id): Promise<ContentDoc | null> {
        const post = await load(id);
        if (!post) return null;
        return {
          ...summary(post),
          format: "markdown",
          source: serializePostSource(postSourceOf(post.row)),
          version: post.version,
        };
      },

      async saveDraft(id, input) {
        await save(id, input.source, input.expectedVersion, input.changeId, input.actor);
        return writeResult(id, input.changeId);
      },

      async publish(id, input) {
        postNotTrashed((await mustMatch(id, input.expectedVersion)).row);
        if (input.source !== undefined) {
          await save(id, input.source, input.expectedVersion, input.changeId, input.actor);
        }
        await setPublished(
          db,
          id,
          true,
          input.publishedAt ? { publishedAt: new Date(input.publishedAt) } : {},
        );
        return writeResult(id, input.changeId);
      },

      async unpublish(id, input) {
        await mustMatch(id, input.expectedVersion);
        await setPublished(db, id, false);
        return writeResult(id, input.changeId);
      },

      // The tags field of the post's source, written alone. A live post's page
      // changes with it.
      async setTags(id, input) {
        const { row } = await held(id, input.expectedVersion);
        await writeSource(
          row,
          { ...postSourceOf(row), tags: input.tags },
          input.changeId,
          input.actor,
        );
        return writeResult(id, input.changeId);
      },

      // A live post leaves the blog as it goes in.
      async trash(id, input) {
        const { row } = await held(id, input.expectedVersion);
        postNotTrashed(row);
        await setTrashed(db, id, true);
        return writeResult(id, input.changeId);
      },

      async restore(id, input) {
        const { row } = await held(id, input.expectedVersion);
        if (!row.trashedAt) throw new RefusedError("This post is not in the trash.");
        await setTrashed(db, id, false);
        return writeResult(id, input.changeId);
      },

      // For good, and only from the trash, so a live post never loses its
      // address in one step.
      async delete(id, input) {
        const { row } = await held(id, input.expectedVersion);
        if (!row.trashedAt)
          throw new RefusedError("Move the post to the trash first: a delete cannot be undone.");
        await deleteBlogPost(db, id, row.slug);
      },

      async rename(id, input) {
        const { row } = await held(id, input.expectedVersion);
        const { newId } = input;
        // A rename's new id is the post's new address, /blog/<id>.
        if (!isSlug(newId)) {
          throw new RefusedError(
            "A post's id is its address, /blog/<id>: lower case letters and digits, joined by single hyphens.",
          );
        }
        const taken = await db
          .select({ id: blogPosts.id })
          .from(blogPosts)
          .where(eq(blogPosts.slug, newId))
          .limit(1);
        if ((await load(newId)) || (taken[0] && taken[0].id !== id))
          throw new RefusedError(`${newId} is already taken.`);
        const previousPath = row.publishedAt && row.slug !== newId ? `/blog/${row.slug}` : null;
        await renamePost(db, row, newId, { redirect: previousPath !== null });
        return { ...(await writeResult(newId, input.changeId)), previousPath };
      },

      // The posts that link to this one, by a further-reading link or by its
      // address in their text, so a trash or a delete warns first (a delete
      // drops the further-reading links).
      async backlinks(id) {
        const post = await load(id);
        if (!post) return [];
        return findBacklinks(db, id, post.row.slug);
      },

      async revisions(id) {
        const post = await load(id);
        if (!post) return null;
        return listPostRevisions(db, post);
      },

      async revisionSource(id, version) {
        const post = await load(id);
        if (!post) return null;
        return revisionSourceOf(db, post, id, version);
      },
    },

    renderVersion: RENDER_VERSION,

    // The draft through the post's own route and layout, in-process
    // (workers/app.ts), so it has the site's header and footer and everything
    // the page shows.
    preview: {
      async render({ id, source }) {
        return renderPreview(options.renderDocument, { id, source }, load);
      },
    },
  };
}
