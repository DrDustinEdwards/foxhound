import { fromBase64, toBase64 } from "@dustinedwards/site-runtime/encoding";
import { errorMessage, logEvent } from "@dustinedwards/site-runtime/log";
import { and, asc, desc, eq, isNotNull, isNull, lte, min } from "drizzle-orm";

import {
  accountEvents,
  accounts,
  changedRows,
  eventDeliveries,
  getDb,
  integrations,
  type Db,
} from "~/db";
import { appOrigin } from "~/lib/app-origin";
import { DAY_MS, HOUR_MS } from "~/lib/constants";
import type { CronJobResult } from "~/lib/cron/run";
import { sendRenderedTransactionalEmail } from "~/lib/email/send";
import { renderFoxhoundAlertEmail } from "~/lib/email/templates";

import { readEndpoint } from "./endpoint";
import { PROGRESS, readStoredType } from "./events";
import { readEventData, type OutboundEvent } from "./payload.server";
import { paymentProgress } from "./payment-progress.server";
import { slackMessage, type SlackMessage } from "./slack-message";
import { postToSlack } from "./slack-post.server";
import { openConfig, type Integration, type IntegrationConfig } from "./store.server";

// Sends what the triggers queued (event_deliveries), every minute. A delivery is claimed by moving its next try on
// before the request goes out, so a run that dies sends it again later and never at the same time: at least once, with
// the same webhook-id each time, as Standard Webhooks says (https://www.standardwebhooks.com).

const MINUTE_MS = 60_000;
/** The wait after each failed try. With none left the event is given up. */
const RETRY_WAITS_MS = [
  MINUTE_MS,
  5 * MINUTE_MS,
  30 * MINUTE_MS,
  2 * HOUR_MS,
  6 * HOUR_MS,
  12 * HOUR_MS,
  DAY_MS,
  DAY_MS,
];
/** Nothing has arrived for this long: turned off, and the merchant told. */
const OFF_AFTER_MS = 5 * DAY_MS;
const TIMEOUT_MS = 10_000;
/** A run starts no send after this long, so it ends before the next one is due. */
const RUN_MS = 40_000;
/** Cloudflare lets one run wait on six answers at a time, and a seventh would spend its ten seconds in line. */
const AT_ONCE = 6;
/** Tools served in one run, and events each. */
const TOOLS_PER_RUN = 50;
const EVENTS_PER_TOOL = 20;

async function signedRequest(
  config: IntegrationConfig,
  event: OutboundEvent,
): Promise<RequestInit> {
  const body = JSON.stringify({
    id: event.id,
    type: event.type,
    timestamp: event.occurredAt.toISOString(),
    data: event.data,
  });
  const at = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    "raw",
    fromBase64(config.secret!.slice("whsec_".length)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${event.id}.${at}.${body}`),
  );
  return {
    body,
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "Foxhound-Webhooks/1.0",
      "webhook-id": event.id,
      "webhook-timestamp": String(at),
      "webhook-signature": `v1,${toBase64(signature)}`,
    },
  };
}

interface Attempt {
  ok: boolean;
  /** The other side says it will never take another. */
  gone: boolean;
  result: string;
  /** The Slack message it wrote or redrew. */
  ref?: string;
}

/** The Slack message an event becomes, and the one its subject already has. */
interface ForSlack {
  message: SlackMessage;
  ref: string | null;
}

/** One try. Never throws, and says no more than the status: a body or an address could hold something private. */
export async function sendEvent(
  tool: Pick<Integration, "kind" | "externalId">,
  config: IntegrationConfig,
  event: OutboundEvent,
  slack: ForSlack = { message: slackMessage(event), ref: null },
): Promise<Attempt> {
  const isSlack = tool.kind === "slack";
  // Checked again at the fetch, and a redirect is refused, so a stored address is the only place an event goes.
  const url = readEndpoint(config.url);
  if (!url) return { ok: false, gone: false, result: "address not allowed" };
  try {
    if (isSlack && config.token) {
      const channel = tool.externalId!.split(":")[1]!;
      const posted = await postToSlack(config.token, channel, slack.message, slack.ref);
      if (posted) return posted;
    }
    const { text, blocks } = slack.message;
    const init: RequestInit = isSlack
      ? {
          body: JSON.stringify({ text, blocks }),
          headers: { "Content-Type": "application/json" },
        }
      : await signedRequest(config, event);
    const response = await fetch(url, {
      ...init,
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel();
    return {
      ok: response.ok,
      // Slack answers 404 for a webhook whose app or channel is gone.
      gone: response.status === 410 || (isSlack && response.status === 404),
      result: String(response.status),
    };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return { ok: false, gone: false, result: timedOut ? "no answer in 10 seconds" : "unreachable" };
  }
}

async function turnOff(env: Env, db: Db, tool: Integration, gone: boolean, now: Date) {
  await db.batch([
    db.update(integrations).set({ disabledAt: now }).where(eq(integrations.id, tool.id)),
    db
      .update(eventDeliveries)
      .set({ nextAttemptAt: null })
      .where(
        and(eq(eventDeliveries.integrationId, tool.id), isNotNull(eventDeliveries.nextAttemptAt)),
      ),
  ]);
  // A Zap that was turned off says so this way: nothing went wrong.
  if (tool.apiKeyId && gone) return;
  const [account] = await db
    .select({ to: accounts.notificationEmail })
    .from(accounts)
    .where(eq(accounts.id, tool.accountId))
    .limit(1);
  if (!account?.to) return;
  const title = `Foxhound stopped sending events to ${tool.label}`;
  const sent = await sendRenderedTransactionalEmail(env, {
    to: account.to,
    rendered: renderFoxhoundAlertEmail({
      subject: title,
      to: account.to,
      alert: {
        level: "warn",
        title,
        intro: "Nothing Foxhound sent there was accepted, so it is turned off.",
        when: now.toISOString(),
        details: [`Turn it back on at ${appOrigin(env)}/settings/integrations`],
      },
    }),
  });
  if (sent.status === "failed")
    logEvent("integration_off_email_failed", { integrationId: tool.id }, { level: "error" });
}

/** The event as its subject's Slack message; null for a step of a payment that has no message to redraw. */
async function forSlack(db: Db, tool: Integration, event: OutboundEvent, subjectId: string) {
  const [last] = await db
    .select({ ref: eventDeliveries.messageRef })
    .from(accountEvents)
    .innerJoin(eventDeliveries, eq(eventDeliveries.eventId, accountEvents.id))
    .where(
      and(
        eq(accountEvents.subjectId, subjectId),
        eq(eventDeliveries.integrationId, tool.id),
        isNotNull(eventDeliveries.messageRef),
      ),
    )
    .orderBy(desc(accountEvents.occurredAt))
    .limit(1);
  const ref = last?.ref ?? null;
  if (event.type === PROGRESS && !ref) return null;
  const progress = event.type.startsWith("payment.")
    ? await paymentProgress(db, tool.accountId, subjectId)
    : null;
  return { message: slackMessage(event, progress), ref };
}

/** This tool's due events, until one fails. One that has failed goes after the rest, so an event the endpoint will not
 *  take holds up no other. */
async function serveTool(env: Env, db: Db, tool: Integration, now: Date, timeLeft: () => boolean) {
  const config = await openConfig(env, tool.sealedConfig);
  const due = await db
    .select({
      id: eventDeliveries.id,
      attempts: eventDeliveries.attempts,
      nextAttemptAt: eventDeliveries.nextAttemptAt,
      eventId: accountEvents.id,
      type: accountEvents.type,
      subjectId: accountEvents.subjectId,
      occurredAt: accountEvents.occurredAt,
    })
    .from(eventDeliveries)
    .innerJoin(accountEvents, eq(accountEvents.id, eventDeliveries.eventId))
    .where(and(eq(eventDeliveries.integrationId, tool.id), lte(eventDeliveries.nextAttemptAt, now)))
    .orderBy(asc(eventDeliveries.attempts), asc(accountEvents.occurredAt))
    .limit(EVENTS_PER_TOOL);

  let sent = 0;
  for (const row of due) {
    if (!timeLeft()) break;
    const mine = eq(eventDeliveries.id, row.id);
    const wait = RETRY_WAITS_MS[row.attempts];
    const retryAt = wait === undefined ? null : new Date(now.getTime() + wait);
    const claim = await db
      .update(eventDeliveries)
      .set({ attempts: row.attempts + 1, nextAttemptAt: retryAt })
      .where(and(mine, eq(eventDeliveries.nextAttemptAt, row.nextAttemptAt!)));
    if (changedRows(claim) === 0) continue;

    const type = readStoredType(row.type);
    const data =
      type && (await readEventData(db, tool.accountId, appOrigin(env), type, row.subjectId));
    const event = type && data && { id: row.eventId, type, occurredAt: row.occurredAt, data };
    const slack =
      event && tool.kind === "slack" ? await forSlack(db, tool, event, row.subjectId) : undefined;
    if (!event || slack === null) {
      await db.update(eventDeliveries).set({ nextAttemptAt: null }).where(mine);
      continue;
    }
    const { ok, gone, result, ref } = await sendEvent(tool, config, event, slack);
    if (ok) {
      sent += 1;
      await db.batch([
        db
          .update(eventDeliveries)
          .set({ deliveredAt: now, nextAttemptAt: null, lastResult: result, messageRef: ref })
          .where(mine),
        db
          .update(integrations)
          .set({ lastDeliveredAt: now, failingSince: null })
          .where(eq(integrations.id, tool.id)),
      ]);
      tool.failingSince = null;
      continue;
    }
    const failingSince = tool.failingSince ?? now;
    await db.batch([
      db.update(eventDeliveries).set({ lastResult: result }).where(mine),
      db.update(integrations).set({ failingSince }).where(eq(integrations.id, tool.id)),
    ]);
    if (gone || now.getTime() - failingSince.getTime() >= OFF_AFTER_MS) {
      await turnOff(env, db, tool, gone, now);
    } else {
      // The rest are due again next minute, behind every tool that has waited longer.
      await db
        .update(eventDeliveries)
        .set({ nextAttemptAt: new Date(now.getTime() + MINUTE_MS) })
        .where(
          and(eq(eventDeliveries.integrationId, tool.id), lte(eventDeliveries.nextAttemptAt, now)),
        );
    }
    return { sent, failed: 1 };
  }
  return { sent, failed: 0 };
}

export async function deliverEvents(env: Env, now = new Date()): Promise<CronJobResult> {
  const db = getDb(env);
  const tools = await db
    .select({ tool: integrations, since: min(eventDeliveries.nextAttemptAt) })
    .from(eventDeliveries)
    .innerJoin(integrations, eq(integrations.id, eventDeliveries.integrationId))
    .innerJoin(accounts, eq(accounts.id, integrations.accountId))
    .where(
      and(
        lte(eventDeliveries.nextAttemptAt, now),
        isNull(integrations.disabledAt),
        isNull(accounts.cancelledAt),
      ),
    )
    .groupBy(integrations.id)
    // One that is failing goes after every one that is not, so it can spend only the time they leave.
    .orderBy(asc(isNotNull(integrations.failingSince)), asc(min(eventDeliveries.nextAttemptAt)))
    .limit(TOOLS_PER_RUN);

  let sent = 0;
  let failed = 0;
  const broken: string[] = [];
  const startedAt = Date.now();
  const timeLeft = () => Date.now() - startedAt < RUN_MS;
  const line = tools.values();
  const serveLine = async () => {
    for (const { tool } of line) {
      try {
        const run = await serveTool(env, db, tool, now, timeLeft);
        sent += run.sent;
        failed += run.failed;
      } catch (error) {
        broken.push(`${tool.id}: ${errorMessage(error)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, serveLine));
  if (broken.length > 0)
    throw new Error(`${broken.length} of ${tools.length} tools not served: ${broken[0]}`);
  return { rowsProcessed: sent, message: `${sent} sent, ${failed} failed` };
}
