import { eq } from "drizzle-orm";

import { accounts, getDb, type Db } from "~/db";

import { DEMO_ACCOUNT_AGE_MS, DEMO_ACCOUNT_ID } from "./constants";
import { ensureDemoSeeded } from "./seed";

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

/** demoSeedDate for a request: seeds the demo first if it is missing. */
export async function demoSeededAt(env: Env): Promise<Date> {
  await ensureDemoSeeded(env);
  return (await demoSeedDate(getDb(env))) ?? new Date();
}
