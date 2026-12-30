import { and, eq, isNull, or, sql } from "drizzle-orm";

import type { Db } from "~/db";
import { getDb, engagementEvents, recoverySteps } from "~/db";
import { executeMoneyWrite } from "~/lib/money/execute";

import {
  CARD_UPDATE_PATH,
  CLICK_SUSPECT_HONEYPOT,
  CLICK_SUSPECT_MIN_MS,
  CLICK_SUSPECT_TOO_FAST,
} from "~/lib/email/constants";

import type { EngagementRecordResult, EngagementSource } from "./agents";
import type { EngagementTokenPayload } from "./token";

// A verified open or click writes an idempotent engagement_events row and stamps the recovery step. clicked_at
// is billable, so the click is a money write through the account's money Durable Object; the open is a plain
// batch. Recorders require an EngagementSource and write nothing when it is automated: required, so a new
// caller fails to compile, and enforced at the write so none can route around ./agents.ts.

/** The steps an email's open or click is stamped on: its own, and those of the payments it listed
 *  (cron/due-together.ts), so each payment the customer was asked for has its own signal. */
const stepsOfEmail = (stepId: string) =>
  or(eq(recoverySteps.id, stepId), eq(recoverySteps.sentWithStepId, stepId));

/** The click's destination without the signed token of a pay link: whoever holds that token can open the page. */
const PAY_LINK = new RegExp(`^(https?://[^/]+${CARD_UPDATE_PATH})/.*$`, "i");
const withoutPayToken = (url: string) => url.replace(PAY_LINK, "$1");

function buildEngagementInsert(
  db: Db,
  payload: EngagementTokenPayload,
  eventType: "open" | "click",
  occurredAt: Date,
) {
  return db
    .insert(engagementEvents)
    .values({
      accountId: payload.accountId,
      recoveryStepId: payload.stepId,
      eventType,
      targetUrl: eventType === "click" && payload.url ? withoutPayToken(payload.url) : null,
      idempotencyKey: `${eventType}:${payload.stepId}`,
      occurredAt,
      createdAt: occurredAt,
    })
    .onConflictDoNothing({ target: engagementEvents.idempotencyKey });
}

/** An automated source returns before anything is written, so no attribution can arise. */
function humanOnly(
  record: (env: Env, payload: EngagementTokenPayload) => Promise<EngagementRecordResult>,
) {
  return async (
    env: Env,
    payload: EngagementTokenPayload,
    source: EngagementSource,
  ): Promise<EngagementRecordResult> =>
    source.automated ? { recorded: false, reason: source.reason } : record(env, payload);
}

/**
 * Written on every human open (no attribution). One UPDATE, so racing opens both count; SQLite evaluates
 * every SET against the old row, so time to open reads the OLD opened_at. Timestamps are epoch ms.
 */
function buildOpenStamp(db: Db, stepId: string, now: Date) {
  const nowMs = now.getTime();
  const firstOpenMs = sql`coalesce(${recoverySteps.openedAt}, ${nowMs})`;
  // A true floor: SQLite's integer division truncates toward zero, so a negative gap (clock skew) takes one more off.
  const gapMs = sql`(${firstOpenMs} - ${recoverySteps.executedAt})`;
  const floorMinutes = sql`(cast(${gapMs} / 60000 as integer) - (case when ${gapMs} < 0 and ${gapMs} % 60000 != 0 then 1 else 0 end))`;
  return db
    .update(recoverySteps)
    .set({
      emailOpenedCount: sql`coalesce(${recoverySteps.emailOpenedCount}, 0) + 1`,
      lastOpenedAt: now,
      openedAt: firstOpenMs,
      timeToOpenMinutes: sql`case
        when ${recoverySteps.timeToOpenMinutes} is null and ${recoverySteps.executedAt} is not null
          then ${floorMinutes}
        else ${recoverySteps.timeToOpenMinutes}
      end`,
    })
    .where(stepsOfEmail(stepId));
}

/**
 * Written on every human click; clicked_at and click_suspect_reason only on the first (they feed billing).
 * One UPDATE, so `clicked_at is null` means "first click" for every column at once.
 *
 * Too fast is decided here, against the row as the money Durable Object commits it: under
 * CLICK_SUSPECT_MIN_MS after executed_at, or executed_at not written yet (emails send first and claim second,
 * so that is the scanner fetch; reading it as "not too fast" let it bill). A first click that is not too fast
 * never clears an earlier honeypot mark.
 */
function buildClickStamp(db: Db, stepId: string, now: Date) {
  const nowMs = now.getTime();
  return db
    .update(recoverySteps)
    .set({
      emailClickedCount: sql`coalesce(${recoverySteps.emailClickedCount}, 0) + 1`,
      lastClickedAt: now,
      clickedAt: sql`coalesce(${recoverySteps.clickedAt}, ${nowMs})`,
      clickSuspectReason: sql`case
        when ${recoverySteps.clickedAt} is null
          and (${recoverySteps.executedAt} is null or ${nowMs} - ${recoverySteps.executedAt} < ${CLICK_SUSPECT_MIN_MS})
          then ${CLICK_SUSPECT_TOO_FAST}
        else ${recoverySteps.clickSuspectReason}
      end`,
    })
    .where(stepsOfEmail(stepId));
}

/** Unconditional on clicked_at (fetch order is not ours to control); never clears an existing reason. */
function buildHoneypotStamp(db: Db, stepId: string) {
  return db
    .update(recoverySteps)
    .set({ clickSuspectReason: CLICK_SUSPECT_HONEYPOT })
    .where(and(stepsOfEmail(stepId), isNull(recoverySteps.clickSuspectReason)));
}

export const recordOpen = humanOnly(async (env, payload) => {
  const db = getDb(env);
  const now = new Date();
  await db.batch([
    buildEngagementInsert(db, payload, "open", now),
    buildOpenStamp(db, payload.stepId, now),
  ]);
  return { recorded: true };
});

/**
 * The billable recorder. The Durable Object's key is per click, since every click moves the counter and a
 * shared key would make each repeat a no-op; the event row keeps its own `click:<stepId>` key.
 */
export const recordClick = humanOnly(async (env, payload) => {
  const db = getDb(env);
  const now = new Date();

  // With no step the stamp matches nothing and the event row's foreign key refuses, so name the outcome here.
  const [step] = await db
    .select({ id: recoverySteps.id })
    .from(recoverySteps)
    .where(eq(recoverySteps.id, payload.stepId))
    .limit(1);
  if (!step) return { recorded: false, reason: "unknown_step" };

  await executeMoneyWrite(env, {
    accountId: payload.accountId,
    idempotencyKey: `click:${payload.stepId}:${now.getTime()}:${crypto.randomUUID()}`,
    build: (tx) => [
      buildEngagementInsert(tx, payload, "click", now),
      buildClickStamp(tx, payload.stepId, now),
    ],
  });
  return { recorded: true };
});

/** A fetch of the honeypot link. The click is still recorded and only marked (a suppressed click would
 *  look like no engagement and lose the evidence). A payment recovered after the mark never bills on it; one
 *  already recorded keeps its attribution. */
export async function recordHoneypot(
  env: Env,
  payload: EngagementTokenPayload,
): Promise<EngagementRecordResult> {
  // No engagement_events row: its event_type CHECK is ('open', 'click'). The mark on the step is the record.
  const db = getDb(env);
  await db.batch([buildHoneypotStamp(db, payload.stepId)]);
  return { recorded: true };
}
