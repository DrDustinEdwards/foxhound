import { eq } from "drizzle-orm";

import { accounts, getDb, type Db } from "~/db";

import { DEMO_ACCOUNT_AGE_MS, DEMO_ACCOUNT_ID } from "./constants";

/** The `now` the demo account in the database was seeded with, read back from its row. Every seed module is a pure function of
 *  `now`, so building a seed with this date gives the rows the demo itself shows. */
export async function demoSeedDate(db: Db): Promise<Date | null> {
  const [row] = await db
    .select({ createdAt: accounts.createdAt })
    .from(accounts)
    .where(eq(accounts.id, DEMO_ACCOUNT_ID))
    .limit(1);
  return row?.createdAt ? new Date(row.createdAt.getTime() + DEMO_ACCOUNT_AGE_MS) : null;
}

const PREVIEW_SLOT_MS = 5 * 60_000;

/** A product page's preview of the demo: the seed is built with the date the demo account was seeded with, so the page shows the
 *  demo's own figures. One build serves every request in the same five minutes (the pages are stored that long). This path only
 *  reads: with no demo account yet, the seed is built with the current time. */
export function demoPreview<T>(build: (seededAt: Date, now: Date) => T) {
  let cached: { key: string; preview: T } | null = null;
  return async (env: Env, nowMs: number): Promise<T> => {
    const seededAt = (await demoSeedDate(getDb(env))) ?? new Date(nowMs);
    const key = `${seededAt.getTime()}:${Math.floor(nowMs / PREVIEW_SLOT_MS)}`;
    if (cached?.key !== key) cached = { key, preview: build(seededAt, new Date(nowMs)) };
    return cached.preview;
  };
}
