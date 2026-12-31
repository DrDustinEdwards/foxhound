import {
  sitemapDocument,
  type SitemapEntry as PrelumEntry,
} from "@drdustinedwards/site-helpers/sitemap";

import { extensionImagePath } from "~/components/extension-picture";
import { getDb } from "~/db";
import { cloudflareContext } from "@dustinedwards/site-runtime/context";
import { getAllPublishedPosts } from "~/lib/blog/queries.server";
import { loadPageDates } from "~/lib/page-dates.server";
import { DECLINE_CODES, DECLINE_CODES_PATH, declineCodePath } from "~/lib/decline-codes/codes";
import { DOC_GUIDES } from "~/lib/marketing/docs-content";
import { siteUrl } from "~/lib/seo/jsonld";
import { DEFAULT_THEME } from "~/lib/theme";

import type { Route } from "./+types/sitemap";

// A new dynamic source maps its own data into entries here, never hand-listing URLs that already exist as data.

// Prelum's entry with a path in place of the absolute loc (the origin comes from env).
type SitemapEntry = Omit<PrelumEntry, "loc"> & { path: string };

/** The pictures a page written in code shows, for the sitemap's image entries (in the default theme, as a crawler sees it). */
const PAGE_IMAGES: Record<string, string[]> = {
  "/product/disputes": [extensionImagePath("capture", DEFAULT_THEME)],
  "/tools/dispute-evidence-extension": [
    extensionImagePath("capture", DEFAULT_THEME),
    extensionImagePath("pdf", DEFAULT_THEME),
  ],
};

// Every static public route belongs here (test/sitemap.test.ts fails on a missing one). lastmod is the day the text last changed (app/lib/page-dates.server.ts), never this request's time.
export const STATIC_PAGES: SitemapEntry[] = [
  { path: "/", changefreq: "weekly", priority: 1.0 },
  { path: "/pricing", changefreq: "monthly", priority: 0.8 },
  { path: "/products", changefreq: "monthly", priority: 0.9 },
  { path: "/product/recovery", changefreq: "monthly", priority: 0.9 },
  { path: "/product/disputes", changefreq: "monthly", priority: 0.9 },
  { path: "/product/intelligence", changefreq: "monthly", priority: 0.9 },
  { path: "/features", changefreq: "monthly", priority: 0.8 },
  { path: "/integrations", changefreq: "monthly", priority: 0.8 },
  { path: "/about", changefreq: "monthly", priority: 0.5 },
  { path: "/contact", changefreq: "yearly", priority: 0.4 },
  { path: "/demos", changefreq: "monthly", priority: 0.7 },
  { path: "/docs", changefreq: "weekly", priority: 0.8 },
  { path: "/audit", changefreq: "monthly", priority: 0.9 },
  { path: "/privacy", changefreq: "yearly", priority: 0.3 },
  { path: "/terms", changefreq: "yearly", priority: 0.3 },
  { path: "/security", changefreq: "yearly", priority: 0.3 },
  { path: "/accessibility", changefreq: "yearly", priority: 0.3 },
  { path: "/blog", changefreq: "weekly", priority: 0.8 },
  { path: "/blog/archive", changefreq: "weekly", priority: 0.7 },
  { path: DECLINE_CODES_PATH, changefreq: "monthly", priority: 0.8 },
  { path: "/tools", changefreq: "monthly", priority: 0.8 },
  { path: "/tools/statement-descriptor", changefreq: "monthly", priority: 0.7 },
  { path: "/tools/chargeback-rebuttal-letter", changefreq: "monthly", priority: 0.7 },
  { path: "/tools/dispute-evidence-extension", changefreq: "monthly", priority: 0.8 },
  { path: "/tools/grok-bot", changefreq: "monthly", priority: 0.8 },
  { path: "/tools/dunning-email-sequence", changefreq: "monthly", priority: 0.7 },
];

const docEntries: SitemapEntry[] = DOC_GUIDES.map((g) => ({
  path: `/docs/${g.slug}`,
  changefreq: "weekly",
  priority: 0.7,
}));

const declineCodeEntriesOf = () => DECLINE_CODES.map((c) => ({ path: declineCodePath(c.code) }));

/** Pages written in code, which no database row dates; the daily page-dates job dates them. */
export function codePagePaths(): string[] {
  return [
    ...STATIC_PAGES.map((p) => p.path),
    ...docEntries.map((p) => p.path),
    ...declineCodeEntriesOf().map((p) => p.path),
  ];
}

export async function loader({ context }: Route.LoaderArgs) {
  const { env } = context.get(cloudflareContext);
  const url = siteUrl(env);
  const db = getDb(env);

  // A post marked noindex is left out.
  const posts = await getAllPublishedPosts(db, { indexedOnly: true });
  // A page the daily job has not dated has no lastmod.
  const dates = await loadPageDates(db);
  const dated = <T extends { path: string }>(entry: T): T & { lastmod?: string } => ({
    ...entry,
    lastmod: dates[entry.path]?.lastmod,
  });

  const postEntries: SitemapEntry[] = posts.map((post) => ({
    path: `/blog/${post.slug}`,
    lastmod: post.updatedAt ?? post.publishedAt,
    changefreq: "monthly",
    priority: 0.7,
  }));

  // A tag page changed when the newest of its posts did.
  const tagNewest = new Map<string, Date>();
  for (const post of posts) {
    const changed = post.updatedAt ?? post.publishedAt;
    for (const tag of post.tags) {
      const seen = tagNewest.get(tag);
      if (changed && (!seen || changed > seen)) tagNewest.set(tag, changed);
    }
  }
  const tagsWithPosts = new Set<string>(posts.flatMap((post) => post.tags));
  const tagEntries: SitemapEntry[] = [...tagsWithPosts].map((tag) => ({
    path: `/blog/tag/${tag}`,
    lastmod: tagNewest.get(tag),
    changefreq: "weekly",
    priority: 0.7,
  }));

  const declineCodeEntries: SitemapEntry[] = declineCodeEntriesOf().map((entry) => ({
    ...entry,
    changefreq: "monthly",
    priority: 0.6,
  }));

  const entries = [
    ...STATIC_PAGES.map(dated),
    ...docEntries.map(dated),
    ...postEntries,
    ...tagEntries,
    ...declineCodeEntries.map(dated),
  ];

  const xml = sitemapDocument(
    entries.map(({ path, ...entry }) => ({
      loc: `${url}${path}`,
      images: PAGE_IMAGES[path]?.map((image) => `${url}${image}`),
      ...entry,
    })),
    { layout: "expanded", lastmodFormat: "datetime" },
  );

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
