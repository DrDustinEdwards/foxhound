import { eq } from "drizzle-orm";
import { inList } from "@dustinedwards/site-runtime/d1";

import { media, type Db } from "~/db";

// Reads of the media index (site-api's tables, written only by lib/carrel/media-adapter.server.ts).

export type MediaRow = typeof media.$inferSelect;

export async function mediaRow(db: Db, key: string): Promise<MediaRow | null> {
  const rows = await db.select().from(media).where(eq(media.key, key)).limit(1);
  return rows[0] ?? null;
}

export async function mediaRowsByKey(db: Db, keys: readonly string[]): Promise<MediaRow[]> {
  if (keys.length === 0) return [];
  return db.select().from(media).where(inList(media.key, keys));
}
