import { logEvent } from "@dustinedwards/site-runtime/log";
import { type AnyColumn, and, eq, inArray, or, sql } from "drizzle-orm";

import type { Db } from "~/db";
import { getDb, engagementEvents, recoveredPayments, recoverySteps } from "~/db";
import { executeMoneyWrite } from "~/lib/money/execute";

import {
  CARD_UPDATE_PATH,
  CLICK_SUSPECT_HONEYPOT,
  CLICK_SUSPECT_MIN_MS,
  CLICK_SUSPECT_TOO_FAST,
  CLICK_SUSPECT_TRAP_MS,
} from "~/lib/email/constants";
import { findAttributionSignals, resolveAttribution } from "~/lib/recovery/attribution";
import { buildReattributionBatch } from "~/lib/recovery/record-recovery";

import type { EngagementRecordResult, EngagementSource } from "./agents";
import type { EngagementTokenPayload } from "./token";

// A verified open or click writes an idempotent engagement_events row and stamps the recovery step. clicked_at
// is billable, so a click, and a hidden link fetch that can undo one, is a money write through the account's money
// Durable Object; the open is a plain batch. Recorders require an EngagementSource and write nothing when it is
// automated: required, so a new caller fails to compile, and enforced at the write so none can route around ./agents.ts.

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

/** THE HONEYPOT TEST: a click and a fetch of the hidden link this close together, in either order, are one scanner. */
const nearTrap = (click: AnyColumn | number, trap: AnyColumn | number) =>
  sql`abs(${click} - ${trap}) <= ${CLICK_SUSPECT_TRAP_MS}`;

/**
 * Written on every human click. clicked_at and click_suspect_reason are the first click's; last_clean_click_at is the
 * latest that passed both tests, so a scanner's click never hides a person's. Together they feed billing.
 *
 * The tests are decided here, against the row as the money Durable Object commits it. Too fast is under
 * CLICK_SUSPECT_MIN_MS after executed_at, or executed_at not written yet (emails send first and claim second,
 * so that is the scanner fetch; reading it as "not too fast" let it bill).
 */
function buildClickStamp(db: Db, stepId: string, now: Date) {
  const nowMs = now.getTime();
  const suspect = sql`case
    when ${recoverySteps.executedAt} is null or ${nowMs} - ${recoverySteps.executedAt} < ${CLICK_SUSPECT_MIN_MS}
      then ${CLICK_SUSPECT_TOO_FAST}
    when ${nearTrap(nowMs, recoverySteps.lastTrapAt)} then ${CLICK_SUSPECT_HONEYPOT}
  end`;
  const recovered = sql`${recoverySteps.failedPaymentId} in (select "failed_payment_id" from ${recoveredPayments})`;
  return db
    .update(recoverySteps)
    .set({
      emailClickedCount: sql`coalesce(${recoverySteps.emailClickedCount}, 0) + 1`,
      lastClickedAt: now,
      clickedAt: sql`coalesce(${recoverySteps.clickedAt}, ${nowMs})`,
      clickSuspectReason: sql`case when ${recoverySteps.clickedAt} is null then ${suspect} else ${recoverySteps.clickSuspectReason} end`,
      lastCleanClickAt: sql`case when ${suspect} is null and not ${recovered} then ${nowMs} else ${recoverySteps.lastCleanClickAt} end`,
    })
    .where(stepsOfEmail(stepId));
}

/** A step's clicks once a fetch of the hidden link at `now` is taken into account. */
function clicksAfterTrap(stepId: string, now: Date) {
  const caught = (click: AnyColumn) =>
    sql`(${stepsOfEmail(stepId)}) and ${nearTrap(click, now.getTime())}`;
  const { clickSuspectReason, clickedAt, lastCleanClickAt } = recoverySteps;
  return {
    clickSuspectReason: sql<
      string | null
    >`case when ${clickSuspectReason} is null and ${caught(clickedAt)} then ${CLICK_SUSPECT_HONEYPOT} else ${clickSuspectReason} end`,
    lastCleanClickAt:
      sql<Date | null>`case when ${caught(lastCleanClickAt)} then null else ${lastCleanClickAt} end`.mapWith(
        lastCleanClickAt,
      ),
  };
}

/** What CLICK_SUSPECT_TRAP_MS is tuned from: negative when the trap came first, null with no click yet. */
function logTrapGap(stepId: string, clickedAt: Date | null, trapAt: Date) {
  logEvent("recovery_trap_click_gap", {
    step_id: stepId,
    gap_seconds: clickedAt && Math.round((trapAt.getTime() - clickedAt.getTime()) / 1000),
  });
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
    .select({ lastTrapAt: recoverySteps.lastTrapAt })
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
  if (step.lastTrapAt) logTrapGap(payload.stepId, now, step.lastTrapAt);
  return { recorded: true };
});

/**
 * A fetch of the hidden link. It marks the clicks beside it and, in the same write, attributes again each recovery not
 * yet invoiced that rested on one. A click made later is tested against last_trap_at when it is recorded.
 */
export async function recordHoneypot(
  env: Env,
  payload: EngagementTokenPayload,
): Promise<EngagementRecordResult> {
  const { stepId, accountId } = payload;
  const db = getDb(env);
  const now = new Date();
  const marks = clicksAfterTrap(stepId, now);
  const payments = db
    .select({ id: recoverySteps.failedPaymentId })
    .from(recoverySteps)
    .where(stepsOfEmail(stepId));
  const recoveriesOfEmail = and(
    eq(recoveredPayments.accountId, accountId),
    inArray(recoveredPayments.failedPaymentId, payments),
  );

  for (;;) {
    const recoveries = await db
      .select({
        failedPaymentId: recoveredPayments.failedPaymentId,
        recoveredAt: recoveredPayments.recoveredAt,
        kind: recoveredPayments.attributionKind,
        ref: recoveredPayments.attributionRef,
      })
      .from(recoveredPayments)
      .where(recoveriesOfEmail);
    const steps = await db
      .select({
        id: recoverySteps.id,
        failedPaymentId: recoverySteps.failedPaymentId,
        stepType: recoverySteps.stepType,
        result: recoverySteps.result,
        executedAt: recoverySteps.executedAt,
        clickedAt: recoverySteps.clickedAt,
        lastClickedAt: recoverySteps.lastClickedAt,
        ...marks,
      })
      .from(recoverySteps)
      .where(inArray(recoverySteps.failedPaymentId, payments));
    const step = steps.find((s) => s.id === stepId);
    if (!step) return { recorded: false, reason: "unknown_step" };

    const moved = recoveries.flatMap((recovery) => {
      if (recovery.kind !== "email_engaged") return [];
      const own = steps.filter((s) => s.failedPaymentId === recovery.failedPaymentId);
      const attribution = resolveAttribution(findAttributionSignals(own, recovery.recoveredAt));
      return attribution.ref === recovery.ref ? [] : [{ ...recovery, attribution }];
    });
    const { changes } = await executeMoneyWrite(env, {
      accountId,
      idempotencyKey: `honeypot:${stepId}:${now.getTime()}:${crypto.randomUUID()}`,
      build: (tx) => [
        // Stamps nothing when a recovery was recorded since the read, so the loop reads again and none is missed.
        tx
          .update(recoverySteps)
          .set({ ...marks, lastTrapAt: now })
          .where(
            and(
              stepsOfEmail(stepId),
              sql`(select count(*) from ${recoveredPayments} where ${recoveriesOfEmail}) = ${recoveries.length}`,
            ),
          ),
        ...moved.flatMap(({ failedPaymentId, recoveredAt, attribution }) =>
          buildReattributionBatch(tx, {
            accountId,
            failedPaymentId,
            recoveredAt,
            attribution,
            fromKinds: ["email_engaged"],
            unbilledOnly: true,
          }),
        ),
      ],
    });
    if (changes?.[0] === 0) continue;

    logTrapGap(stepId, step.lastClickedAt, now);
    for (const [i, { failedPaymentId }] of moved.entries()) {
      // The first of its two statements changed no row: the recovery is already on an invoice.
      if (changes?.[1 + 2 * i] !== 0) continue;
      logEvent(
        "recovery_click_suspect_after_invoice",
        { failed_payment_id: failedPaymentId, step_id: stepId },
        { level: "warn" },
      );
    }
    return { recorded: true };
  }
}
