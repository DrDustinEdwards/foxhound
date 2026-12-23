import { titleCase } from "@drdustinedwards/site-helpers/text";

import { IndexRows } from "~/components/index-rows";
import type { BlogPostSummary } from "~/lib/blog/queries.server";

// The posts of /blog and /blog/tag/:tag as ruled rows: the title as the link, the excerpt, and the first tag.
export function PostRows({ posts }: { posts: BlogPostSummary[] }) {
  return (
    <IndexRows
      rows={posts.map((post) => ({
        to: `/blog/${post.slug}`,
        title: post.title,
        text: post.excerpt,
        end: post.tags[0] ? <span className="fh-quiet">{titleCase(post.tags[0])}</span> : undefined,
      }))}
    />
  );
}
