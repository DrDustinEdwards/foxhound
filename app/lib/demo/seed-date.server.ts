import { eq } from "drizzle-orm";

import { accounts, getDb, type Db } from "~/db";

import { DEMO_ACCOUNT_AGE_MS, DEMO_ACCOUNT_ID } from "./constants";

/** The `now` the demo was seeded with. Seed modules are pure in `now`, so this date rebuilds the demo's own rows. */
export async function demoSeedDate(db: Db): Promise<Date | null> {
  const [row] = await db
    .select({ createdAt: accounts.createdAt })
    .from(accounts)
    .where(eq(accounts.id, DEMO_ACCOUNT_ID))
    .limit(1);
  return row?.createdAt ? new Date(row.createdAt.getTime() + DEMO_ACCOUNT_AGE_MS) : null;
}

const PREVIEW_SLOT_MS = 5 * 60_000;

/** A product page's preview built with the demo's seed date, so it shows the demo's figures; cached five minutes (as
 *  long as the pages are). Read-only: with no demo account yet it uses the current time. */
export function demoPreview<T>(build: (seededAt: Date, now: Date) => T) {
  let cached: { key: string; preview: T } | null = null;
  return async (env: Env, nowMs: number): Promise<T> => {
    const seededAt = (await demoSeedDate(getDb(env))) ?? new Date(nowMs);
    const key = `${seededAt.getTime()}:${Math.floor(nowMs / PREVIEW_SLOT_MS)}`;
    if (cached?.key !== key) cached = { key, preview: build(seededAt, new Date(nowMs)) };
    return cached.preview;
  };
}
