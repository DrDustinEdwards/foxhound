import { defineHead, type HeadImage } from "@drdustinedwards/site-helpers/head";
import { jsonLd } from "@drdustinedwards/site-helpers/schema";
import type { MiddlewareFunction } from "react-router";

// Shared meta-tag builder, so every marketing route emits the same tag set. /og/default (app/routes/files/og.ts) is the shared fallback card image, a
// real 1200x630; callers with per-entity art (blog posts) pass `image` with that picture's own
// size, or none where it is not known.
/** For pages a search engine has no business indexing: the sign-in pages, the
 *  signed-in app and the admin. Their layouts also send `X-Robots-Tag`. */
export const NOINDEX = { name: "robots", content: "noindex" } as const;

/** A route's `meta` for a page kept out of search: its whole `<title>` and the noindex tag. */
export function noindexMeta(title: string) {
  const tags = [{ title }, NOINDEX];
  return () => tags;
}

/** The header form of NOINDEX, for a layout's middleware: it covers every
 *  response under the layout, the ones with no `<head>` as well. */
export const noindexHeader: MiddlewareFunction<Response> = async (_args, next) => {
  const response = await next();
  response.headers.set("X-Robots-Tag", "noindex");
  return response;
};

/** The section pages a breadcrumb trail passes through, by path. */
const SECTIONS = {
  "/blog": "Blog",
  "/docs": "Docs",
  "/decline-codes": "Decline codes",
  "/products": "Products",
};

export interface MarketingMetaInput {
  /** The page's own title, without the site's suffix, unless `fullTitle`. */
  title: string;
  /** The site's suffix, " - Foxhound" unless given, such as " - Foxhound Blog". A title too long for a
   *  search result drops it and is cut at a word (Prelum's searchTitle); the
   *  share card keeps the whole title. */
  suffix?: string;
  /** `title` is already the whole `<title>` (the home page's). */
  fullTitle?: boolean;
  description: string;
  path: string;
  siteUrl: string;
  /** Overrides the default `${siteUrl}${path}` (blog posts have their own
   *  canonicalUrl column). */
  canonical?: string;
  /** Overrides the default `${siteUrl}/og/default` (blog posts have their
   *  own cover image or generated per-post card). */
  image?: HeadImage;
  /** Overrides `title` for og:title/twitter:title (blog posts use the clean
   *  headline, not the "- Foxhound Blog"-suffixed <title> string). */
  ogTitle?: string;
  ogType?: "website" | "article";
  /** The WebPage subtype: `CollectionPage` for an index. */
  pageType?: string;
  /** robots noindex (a blog post's search field). */
  noindex?: boolean;
}

/** Prelum's head: the tags, and the page's WebPage and BreadcrumbList (from `SECTIONS`) joined to the site's WebSite node. */
function marketingMeta({
  title,
  suffix = " - Foxhound",
  fullTitle,
  description,
  path,
  siteUrl,
  canonical,
  image,
  ogTitle,
  ogType = "website",
  pageType,
  noindex,
}: MarketingMetaInput) {
  return defineHead({
    origin: siteUrl,
    siteName: "Foxhound",
    image: {
      url: `${siteUrl}/og/default`,
      width: 1200,
      height: 630,
      type: "image/png",
      alt: "Foxhound",
    },
    suffix,
    sections: SECTIONS,
  })({
    title,
    fullTitle,
    description,
    path,
    canonical,
    socialTitle: ogTitle ?? (fullTitle ? undefined : `${title}${suffix}`),
    image,
    type: ogType,
    pageType,
    noindex,
  });
}

/** A public page's `meta` from its loader's `siteUrl`: marketingMeta's tags, then each JSON-LD node `nodes` builds, which waits for the loader (an error page has no origin to put in them). */
export function pageMeta(
  loaderData: { siteUrl: string } | undefined,
  page: Omit<MarketingMetaInput, "siteUrl">,
  nodes?: (siteUrl: string) => Parameters<typeof jsonLd>[0][],
) {
  const siteUrl = loaderData?.siteUrl ?? "";
  return [
    ...marketingMeta({ ...page, siteUrl }),
    ...(loaderData && nodes ? nodes(siteUrl).map(jsonLd) : []),
  ];
}

/**
 * A canonical URL a page may emit: an absolute https URL with no credentials, else null (the caller falls back to
 * the page's own URL). A post's `canonicalUrl` is text a writer typed, so it is checked before it reaches a
 * `<link rel="canonical">` or the share row.
 */
export function safeCanonicalUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
  return parsed.href;
}
