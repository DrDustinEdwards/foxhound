import { defineHead, type HeadImage } from "@drdustinedwards/site-helpers/head";
import { jsonLd } from "@drdustinedwards/site-helpers/schema";

// Every marketing route's tags come from here. /og/default is the fallback card (1200x630); per-entity art passes
// its own size, or none when unknown.

const SECTIONS = {
  "/blog": "Blog",
  "/docs": "Docs",
  "/decline-codes": "Decline Codes",
  "/products": "Products",
  "/tools": "Tools",
};

export interface MarketingMetaInput {
  /** Without the site's suffix, unless `fullTitle`. */
  title: string;
  /** A title too long for search drops it and is cut at a word (searchTitle); the share card keeps it whole. */
  suffix?: string;
  /** `title` is already the whole `<title>`. */
  fullTitle?: boolean;
  description: string;
  path: string;
  siteUrl: string;
  /** Default `${siteUrl}${path}`. */
  canonical?: string;
  /** Default `${siteUrl}/og/default`. */
  image?: HeadImage;
  /** For og:title/twitter:title, without the <title> suffix. */
  ogTitle?: string;
  ogType?: "website" | "article";
  /** The WebPage subtype: `CollectionPage` for an index. */
  pageType?: string;
  /** robots noindex (a blog post's search field). */
  noindex?: boolean;
}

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

/** JSON-LD `nodes` wait for the loader: an error page has no origin to put in them. */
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
 * Absolute https with no credentials, else null. A post's `canonicalUrl` is typed by a writer, so it is checked
 * before it reaches `<link rel="canonical">` or the share row.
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
