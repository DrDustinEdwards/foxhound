// The markdown source Carrel reads and writes for one post: front matter whose values are one-line JSON literals, so
// the round trip is lossless without a YAML parser.

import { jsonSource, JsonSourceError } from "@dustinedwards/site-api/frontmatter";

export interface PostSource {
  title: string;
  slug: string | null;
  excerpt: string;
  author: string;
  tags: string[];
  featured: boolean;
  searchTitle?: string | null;
  description?: string | null;
  canonical?: string | null;
  image?: string | null;
  imageAlt?: string | null;
  noindex?: boolean;
  body: string;
}

export { JsonSourceError as SourceError };

const FIELDS = {
  title: "text",
  slug: "text",
  excerpt: "text",
  author: "text",
  tags: "list",
  featured: "flag",
  searchTitle: "text",
  description: "text",
  canonical: "text",
  image: "text",
  imageAlt: "text",
  noindex: "flag",
} as const;
const SOURCE = jsonSource(FIELDS, { required: ["title"] });
/**
 * A preview may read a draft with no title or front matter yet.
 */
const PREVIEW_SOURCE = jsonSource(FIELDS);

export function serializePostSource({
  body,
  slug,
  searchTitle,
  description,
  canonical,
  image,
  imageAlt,
  noindex,
  ...post
}: PostSource): string {
  return SOURCE.write(
    {
      ...post,
      slug: slug || undefined,
      searchTitle: searchTitle || undefined,
      description: description || undefined,
      canonical: canonical || undefined,
      image: image || undefined,
      imageAlt: imageAlt || undefined,
      noindex: noindex || undefined,
    },
    body,
  );
}

/** With `preview`, a missing title reads as "Untitled"; a save still refuses it. */
export function parsePostSource(
  source: string,
  defaults: { author: string },
  { preview = false } = {},
): PostSource {
  const { values: v, body } = (preview ? PREVIEW_SOURCE : SOURCE).read(source);
  return {
    title: v.title?.trim() ? v.title : preview ? "Untitled" : "",
    slug: v.slug ?? null,
    excerpt: v.excerpt ?? "",
    author: v.author ?? defaults.author,
    tags: v.tags ?? [],
    featured: v.featured ?? false,
    searchTitle: v.searchTitle?.trim() || null,
    description: v.description?.trim() || null,
    canonical: v.canonical?.trim() || null,
    image: v.image?.trim() || null,
    imageAlt: v.imageAlt?.trim() || null,
    noindex: v.noindex ?? false,
    body,
  };
}
