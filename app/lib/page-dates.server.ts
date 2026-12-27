import { trackRenderedPageDates, type PageRecord } from "@drdustinedwards/site-helpers/lastmod";
import { sql } from "drizzle-orm";
import { inList, chunked, rowsPerInsert } from "@dustinedwards/site-runtime/d1";

import { getDb, pageDateRows, type Db } from "~/db";
import type { CronHandler } from "~/lib/cron/run";
import { siteUrl } from "~/lib/seo/jsonld";

// Code-written sitemap pages have no row to date them, so a daily job hashes each page's Markdown and keeps the
// day it last changed in page_dates.

export async function loadPageDates(db: Db): Promise<PageRecord> {
  const rows = await db.select().from(pageDateRows);
  return Object.fromEntries(rows.map((r) => [r.path, { hash: r.hash, lastmod: r.lastmod }]));
}

async function savePageDates(db: Db, record: PageRecord): Promise<void> {
  const previous = await loadPageDates(db);
  const changed = Object.entries(record).filter(
    ([path, entry]) => previous[path]?.hash !== entry.hash,
  );
  // D1 takes 100 bound variables a statement; three columns a row.
  for (const part of chunked(changed, rowsPerInsert(3))) {
    await db
      .insert(pageDateRows)
      .values(part.map(([path, entry]) => ({ path, ...entry })))
      .onConflictDoUpdate({
        target: pageDateRows.path,
        set: { hash: sqlExcluded("hash"), lastmod: sqlExcluded("lastmod") },
      });
  }
  const gone = Object.keys(previous).filter((path) => !(path in record));
  if (gone.length > 0) await db.delete(pageDateRows).where(inList(pageDateRows.path, gone));
}

const sqlExcluded = (column: string) => sql.raw(`excluded.${column}`);

export const runCodePageDates: CronHandler = async (env) => {
  const { codePagePaths } = await import("~/routes/files/sitemap");
  const db = getDb(env);
  const { record, changed } = await trackRenderedPageDates({
    paths: codePagePaths(),
    origin: siteUrl(env),
    env,
    load: () => loadPageDates(db),
    save: (next) => savePageDates(db, next),
  });
  return {
    rowsProcessed: Object.keys(record).length,
    message: changed ? "page dates updated" : "no page changed",
  };
};
