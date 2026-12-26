import { Link } from "capsomer/react/link";

import type { BlogPostSummary } from "~/lib/blog/queries.server";

// The posts of /blog and /blog/tag/:tag as plain rows: the title as the link, then the summary.
// `level` keeps the outline whole: an h3 under /blog's topic h2s, an h2 on a tag page.
export function BlogPostRows({ posts, level = 3 }: { posts: BlogPostSummary[]; level?: 2 | 3 }) {
  const Title = level === 2 ? "h2" : "h3";
  return (
    <ul className="fh-post-rows" data-cols={level === 2 ? "2" : undefined}>
      {posts.map((post) => (
        <li key={post.slug}>
          <Title className="fh-item-title fh-medium">
            <Link to={`/blog/${post.slug}`}>{post.title}</Link>
          </Title>
          <p className="fh-copy fh-relaxed fh-soft">{post.excerpt}</p>
        </li>
      ))}
    </ul>
  );
}
