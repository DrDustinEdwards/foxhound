import type Stripe from "stripe";

import { executeMoneyWrite } from "~/lib/money/execute";
import { buildClaimOnlyBatch, type WebhookClaimInput } from "./batches";
import type { WebhookIntent } from "./intent";

export type WebhookOutcome =
  | { status: "applied" }
  | { status: "duplicate" }
  | { status: "ignored"; reason: string }
  | { status: "error"; message: string };

/** What every intent handler gets: the event, the account it resolved to, the
 *  claim row and the money-write idempotency key, all fixed per delivery. */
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

/** Commit the claim alone, with no other write: the event is recorded and ignored for
 *  `reason`, or comes back a duplicate when it was already claimed. `keepPayload: false` records it without the
 *  event's body. */
export async function claimOnly(
  ctx: WebhookContext,
  reason: string,
  { keepPayload = true } = {},
): Promise<WebhookOutcome> {
  const claim = keepPayload ? ctx.claim : { ...ctx.claim, payload: {} };
  const { applied } = await executeMoneyWrite(ctx.env, {
    accountId: ctx.accountId,
    idempotencyKey: ctx.idempotencyKey,
    build: (db) => buildClaimOnlyBatch(db, claim),
  });
  return applied ? { status: "ignored", reason } : { status: "duplicate" };
}
