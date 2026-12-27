import { and, asc, eq, gt, isNotNull, lte, sql } from "drizzle-orm";

import { type Db, deletedCustomers, getDb, webhookEvents } from "~/db";
import type { CronJobResult } from "~/lib/cron/run";

// Stored Stripe events about a deleted customer lose their payload; the claim rows stay, since they stop a redelivery
// being handled twice. An account can hold more events than one D1 statement may read, so they are scrubbed a page at
// a time in rowid order, each page committed with its cursor: first by the webhook, the rest by the nightly job.

const PAGE_EVENTS = 500;
const PAGES_PER_WEBHOOK = 10;
const PAGES_PER_NIGHT = 200;

const rowid = sql<number>`${webhookEvents}.rowid`;

type Pending = Pick<
  typeof deletedCustomers.$inferSelect,
  "id" | "accountId" | "stripeCustomerId" | "eventsScrubCursor"
>;

/** Returns the pages read and whether all are done. */
async function scrubPages(
  db: Db,
  customer: Pending,
  pages: number,
): Promise<{ read: number; done: boolean }> {
  const save = (eventsScrubCursor: number | null) =>
    db
      .update(deletedCustomers)
      .set({ eventsScrubCursor })
      .where(eq(deletedCustomers.id, customer.id));
  let cursor = customer.eventsScrubCursor ?? 0;
  for (let read = 1; read <= pages; read += 1) {
    const after = and(eq(webhookEvents.accountId, customer.accountId), gt(rowid, cursor));
    const page = await db
      .select({ rowid })
      .from(webhookEvents)
      .where(after)
      .orderBy(asc(rowid))
      .limit(PAGE_EVENTS);
    const last = page.at(-1)?.rowid ?? cursor;
    const done = page.length < PAGE_EVENTS;
    await db.batch([
      db
        .update(webhookEvents)
        .set({ payload: {} })
        .where(
          and(
            after,
            lte(rowid, last),
            sql`instr(${webhookEvents.payload}, ${customer.stripeCustomerId}) > 0`,
          ),
        ),
      save(done ? null : last),
    ]);
    if (done) return { read, done };
    cursor = last;
  }
  return { read: pages, done: false };
}

const pendingColumns = {
  id: deletedCustomers.id,
  accountId: deletedCustomers.accountId,
  stripeCustomerId: deletedCustomers.stripeCustomerId,
  eventsScrubCursor: deletedCustomers.eventsScrubCursor,
};

/** Right after the deletion committed. */
export async function startEventScrub(
  env: Env,
  accountId: string,
  stripeCustomerId: string,
): Promise<void> {
  const db = getDb(env);
  const [customer] = await db
    .select(pendingColumns)
    .from(deletedCustomers)
    .where(
      and(
        eq(deletedCustomers.accountId, accountId),
        eq(deletedCustomers.stripeCustomerId, stripeCustomerId),
        isNotNull(deletedCustomers.eventsScrubCursor),
      ),
    )
    .limit(1);
  if (customer) await scrubPages(db, customer, PAGES_PER_WEBHOOK);
}

/** Oldest deletion first, within one run's pages. */
export async function sweepDeletedCustomerEvents(env: Env): Promise<CronJobResult> {
  const db = getDb(env);
  const pending = await db
    .select(pendingColumns)
    .from(deletedCustomers)
    .where(isNotNull(deletedCustomers.eventsScrubCursor))
    .orderBy(asc(deletedCustomers.deletedAt))
    .limit(PAGES_PER_NIGHT);
  let pages = PAGES_PER_NIGHT;
  let finished = 0;
  for (const customer of pending) {
    if (pages <= 0) break;
    const { read, done } = await scrubPages(db, customer, pages);
    pages -= read;
    if (done) finished += 1;
  }
  return {
    rowsProcessed: finished,
    message: `${finished} of ${pending.length} deleted customers' events scrubbed`,
  };
}
