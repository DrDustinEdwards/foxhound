import type Stripe from "stripe";

import type { MoneyWriteBuilder } from "~/db/money-write";
import { executeMoneyWrite } from "~/lib/money/execute";
import { buildWebhookClaim, type WebhookClaimInput } from "./batches";
import type { WebhookIntent } from "./intent";

export type WebhookOutcome =
  | { status: "applied" }
  | { status: "duplicate" }
  | { status: "ignored"; reason: string }
  | { status: "error"; message: string };

/** All fixed per delivery. */
export interface WebhookContext {
  env: Env;
  event: Stripe.Event;
  receivedAt: Date;
  accountId: string;
  connectionId: string;
  claim: WebhookClaimInput;
  idempotencyKey: string;
}

export type IntentOf<K extends WebhookIntent["kind"]> = Extract<WebhookIntent, { kind: K }>;

/** False when the event was already claimed. */
export async function commitBatch(ctx: WebhookContext, build: MoneyWriteBuilder): Promise<boolean> {
  const { applied } = await executeMoneyWrite(ctx.env, {
    accountId: ctx.accountId,
    idempotencyKey: ctx.idempotencyKey,
    build,
  });
  return applied;
}

export function writeOutcome(applied: boolean): WebhookOutcome {
  return applied ? { status: "applied" } : { status: "duplicate" };
}

/** Record the event and ignore it for `reason`, writing nothing else. */
export async function claimOnly(
  ctx: WebhookContext,
  reason: string,
  { keepPayload = true } = {},
): Promise<WebhookOutcome> {
  const claim = keepPayload ? ctx.claim : { ...ctx.claim, payload: {} };
  const applied = await commitBatch(ctx, (db) => [buildWebhookClaim(db, claim)]);
  return applied ? { status: "ignored", reason } : { status: "duplicate" };
}
