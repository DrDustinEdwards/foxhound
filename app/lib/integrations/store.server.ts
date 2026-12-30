import { toBase64 } from "@dustinedwards/site-runtime/encoding";
import { and, desc, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";

import {
  accountEvents,
  accounts,
  apiKeys,
  changedRows,
  eventDeliveries,
  integrations,
  type Db,
} from "~/db";
import { countRows } from "~/db/scope";
import { decryptToken, encryptToken } from "~/lib/stripe/encryption";

import { INTEGRATION_KEY_SCOPE } from "./keys.server";
import { listensTo, PROGRESS, type EventType } from "./events";

export type IntegrationKind = "webhook" | "slack" | "intercom";

/** What the sealed column holds. */
export interface IntegrationConfig {
  /** Where events are posted: the merchant's endpoint, or a Slack channel's webhook. */
  url?: string;
  /** The Standard Webhooks signing secret, "whsec_" and base64. */
  secret?: string;
  /** The tool's access token. */
  token?: string;
}

/** Every Zap is one endpoint, so this is far above what a merchant sets up by hand. */
const MAX_INTEGRATIONS = 100;

export type Integration = typeof integrations.$inferSelect;

export const openConfig = async (env: Env, sealed: string): Promise<IntegrationConfig> =>
  JSON.parse(await decryptToken(env, sealed)) as IntegrationConfig;

/** Null when the account is at its limit. */
export async function addIntegration(
  env: Env,
  db: Db,
  input: {
    accountId: string;
    kind: IntegrationKind;
    label: string;
    events: EventType[] | null;
    config: IntegrationConfig;
    externalId?: string;
    apiKeyId?: string;
  },
): Promise<string | null> {
  const { accountId, config, events, ...rest } = input;
  if (
    (await countRows(db, integrations, eq(integrations.accountId, accountId))) >= MAX_INTEGRATIONS
  )
    return null;
  const id = crypto.randomUUID();
  await db.insert(integrations).values({
    ...rest,
    id,
    accountId,
    events: events && listensTo(input.kind, events),
    sealedConfig: await encryptToken(env, JSON.stringify(config)),
    createdAt: new Date(),
  });
  return id;
}

/** An endpoint and its new signing secret, returned so it can be shown once. */
export async function addWebhook(
  env: Env,
  db: Db,
  input: { accountId: string; url: string; events: EventType[]; apiKeyId?: string },
): Promise<{ id: string; secret: string } | null> {
  const { url, ...rest } = input;
  const secret = `whsec_${toBase64(crypto.getRandomValues(new Uint8Array(32)))}`;
  const id = await addIntegration(env, db, {
    ...rest,
    kind: "webhook",
    label: new URL(url).hostname,
    config: { url, secret },
  });
  return id === null ? null : { id, secret };
}

/** Whole rows, for accounts about to be scrubbed: the tokens that remove Foxhound from Slack and Intercom go with them. */
export const toolsOf = (db: Db, accountIds: string[]): Promise<Integration[]> =>
  db.select().from(integrations).where(inArray(integrations.accountId, accountIds));

export function listIntegrations(db: Db, accountId: string) {
  return db
    .select({
      id: integrations.id,
      kind: integrations.kind,
      label: integrations.label,
      events: integrations.events,
      createdAt: integrations.createdAt,
      lastDeliveredAt: integrations.lastDeliveredAt,
      failingSince: integrations.failingSince,
      disabledAt: integrations.disabledAt,
      /** Made by a key, so its events are that tool's to choose. */
      apiKeyId: integrations.apiKeyId,
    })
    .from(integrations)
    .where(eq(integrations.accountId, accountId))
    .orderBy(desc(integrations.createdAt));
}

const own = (accountId: string, id: string) =>
  and(eq(integrations.accountId, accountId), eq(integrations.id, id));

/** Null when it is not this account's. */
export async function getIntegration(db: Db, accountId: string, id: string) {
  const [row] = await db.select().from(integrations).where(own(accountId, id)).limit(1);
  return row ?? null;
}

/** The connection a tool's own call speaks for. */
export async function findByExternalId(db: Db, kind: IntegrationKind, externalId: string) {
  const [row] = await db
    .select({
      id: integrations.id,
      accountId: integrations.accountId,
      disabledAt: integrations.disabledAt,
    })
    .from(integrations)
    .innerJoin(accounts, eq(accounts.id, integrations.accountId))
    .where(
      and(
        eq(integrations.kind, kind),
        eq(integrations.externalId, externalId),
        isNull(accounts.cancelledAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Its deliveries go with it. False when it is not this account's, or, given the sealed config it was read with, when
 *  it has been renewed since. */
export async function removeIntegration(
  db: Db,
  accountId: string,
  id: string,
  sealedConfig?: string,
): Promise<boolean> {
  const still = and(
    own(accountId, id),
    sealedConfig === undefined ? undefined : eq(integrations.sealedConfig, sealedConfig),
  );
  const [, removed] = await db.batch([
    db
      .delete(eventDeliveries)
      .where(
        and(
          eq(eventDeliveries.accountId, accountId),
          inArray(
            eventDeliveries.integrationId,
            db.select({ id: integrations.id }).from(integrations).where(still),
          ),
        ),
      ),
    db.delete(integrations).where(still),
  ]);
  return changedRows(removed) > 0;
}

export async function setIntegrationEvents(
  db: Db,
  accountId: string,
  { id, kind }: Pick<Integration, "id" | "kind">,
  events: EventType[],
): Promise<void> {
  await db
    .update(integrations)
    .set({ events: listensTo(kind, events) })
    .where(own(accountId, id));
}

/** Turned back on after failing: what it missed while off is not sent. */
export async function enableIntegration(db: Db, accountId: string, id: string): Promise<void> {
  await db
    .update(integrations)
    .set({ disabledAt: null, failingSince: null })
    .where(own(accountId, id));
}

/** Revokes an integration key and ends every endpoint it made, in one step, so no endpoint outlives its key. Safe to
 *  ask again. False when it is not this account's. */
export async function revokeIntegrationKey(
  db: Db,
  accountId: string,
  keyId: string,
): Promise<boolean> {
  const mine = and(
    eq(apiKeys.id, keyId),
    eq(apiKeys.accountId, accountId),
    eq(apiKeys.scope, INTEGRATION_KEY_SCOPE),
  );
  const [key] = await db.select({ id: apiKeys.id }).from(apiKeys).where(mine).limit(1);
  if (!key) return false;
  const made = and(eq(integrations.accountId, accountId), eq(integrations.apiKeyId, keyId));
  await db.batch([
    db
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(and(mine, isNull(apiKeys.revokedAt))),
    db
      .delete(eventDeliveries)
      .where(
        and(
          eq(eventDeliveries.accountId, accountId),
          inArray(
            eventDeliveries.integrationId,
            db.select({ id: integrations.id }).from(integrations).where(made),
          ),
        ),
      ),
    db.delete(integrations).where(made),
  ]);
  return true;
}

const RECENT_DELIVERIES = 20;

/** The tries of the newest events, newest event first; one still waiting for its first try is not listed. */
export function recentDeliveries(db: Db, accountId: string) {
  return db
    .select({
      id: eventDeliveries.id,
      type: accountEvents.type,
      label: integrations.label,
      occurredAt: accountEvents.occurredAt,
      deliveredAt: eventDeliveries.deliveredAt,
      attempts: eventDeliveries.attempts,
      nextAttemptAt: eventDeliveries.nextAttemptAt,
      lastResult: eventDeliveries.lastResult,
    })
    .from(eventDeliveries)
    .innerJoin(accountEvents, eq(accountEvents.id, eventDeliveries.eventId))
    .innerJoin(
      integrations,
      and(
        eq(integrations.id, eventDeliveries.integrationId),
        eq(integrations.accountId, eventDeliveries.accountId),
      ),
    )
    .where(
      and(
        eq(eventDeliveries.accountId, accountId),
        isNotNull(eventDeliveries.lastResult),
        ne(accountEvents.type, PROGRESS),
      ),
    )
    .orderBy(desc(accountEvents.occurredAt))
    .limit(RECENT_DELIVERIES);
}

/** What the owner is told after Resend. */
export const RESENT = {
  queued: "It will be sent again within a minute.",
  waiting: "It is already on its way.",
} as const;

/** Due again now, whether it had arrived or was given up. "waiting" when a try is already due or under way, which is
 *  left alone; "off" when there is no such delivery, or its tool is off. */
export async function resendDelivery(
  db: Db,
  accountId: string,
  deliveryId: string,
  now: Date,
): Promise<"queued" | "waiting" | "off"> {
  const on = db
    .select({ id: integrations.id })
    .from(integrations)
    .where(and(eq(integrations.accountId, accountId), isNull(integrations.disabledAt)));
  const mine = and(
    eq(eventDeliveries.id, deliveryId),
    eq(eventDeliveries.accountId, accountId),
    inArray(eventDeliveries.integrationId, on),
  );
  const due = await db
    .update(eventDeliveries)
    .set({ nextAttemptAt: now, attempts: 0, deliveredAt: null })
    .where(and(mine, isNull(eventDeliveries.nextAttemptAt)));
  if (changedRows(due) > 0) return "queued";
  return (await countRows(db, eventDeliveries, mine)) > 0 ? "waiting" : "off";
}
