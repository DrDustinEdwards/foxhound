import { and, eq, sql } from "drizzle-orm";
import type Stripe from "stripe";

import type { Db, MoneyWriteBatch } from "~/db";
import { disputeApprovals, disputes, getDb, outcomes } from "~/db";
import type { DisputeState } from "~/lib/constants";
import { executeMoneyWrite } from "~/lib/money/execute";
import { type ConnectionCredential, reachConnection } from "~/lib/stripe/connection-client";
import { buildDisputeResolutionUpdate } from "~/lib/webhooks/dispute-batches";

import { canApproveDispute } from "./approval";

// One money batch through the per-account Durable Object, keyed on the dispute, so resolution and outcome row commit
// together and a second Accept is a no-op. A Stripe failure writes nothing; only a 4xx counts as a refusal.

export type AcceptDisputeResult = { status: "accepted" } | { status: "error"; message: string };

export interface AcceptDisputeInput {
  accountId: string;
  disputeId: string;
  stripeDisputeId: string;
  state: string;
  amountCents: number;
  currency: string;
  connection: ConnectionCredential;
  acceptedAt: Date;
}

const ACCEPT_CLOSED_MESSAGE =
  "This dispute is already closed or submitted, so it cannot be accepted.";
export const ACCEPT_APPROVED_MESSAGE =
  "This dispute's evidence has been approved for submission, so it cannot be accepted here.";
// The close carries a stable idempotency key, and Stripe returns the stored result of a keyed request for 24 hours,
// a 500 included (nothing is stored for a 409, 429, validation failure or unreceived request).
const ACCEPT_UNKNOWN_MESSAGE =
  "Something went wrong while accepting. Stripe may or may not have closed this dispute, so check it in Stripe before trying again. If Stripe returned a server error, trying again here within 24 hours gets the same answer.";

function stripeCloseIdempotencyKey(disputeId: string): string {
  return `dispute-accept:${disputeId}`;
}

const DISPUTE_ACCEPTED_EVENT = "dispute_accepted";
const DISPUTE_ACCEPTED_OUTCOME = "accepted";

function acceptIdempotencyKey(disputeId: string): string {
  return `dispute-accepted:${disputeId}`;
}

function buildDisputeAcceptBatch(
  db: Db,
  input: Pick<
    AcceptDisputeInput,
    "accountId" | "disputeId" | "stripeDisputeId" | "amountCents" | "currency" | "acceptedAt"
  >,
): MoneyWriteBatch {
  const key = acceptIdempotencyKey(input.disputeId);
  return [
    buildDisputeResolutionUpdate(db, {
      accountId: input.accountId,
      stripeDisputeId: input.stripeDisputeId,
      won: false,
      amountCents: input.amountCents,
      currency: input.currency,
      cap: null,
      capError: null,
      foxhoundSubmitted: false,
      resolvedAt: input.acceptedAt,
    }),
    db.insert(outcomes).select(
      db
        .select({
          id: sql<string>`${crypto.randomUUID()}`.as("id"),
          accountId: disputes.accountId,
          product: sql<string>`'disputes'`.as("product"),
          eventType: sql<string>`${DISPUTE_ACCEPTED_EVENT}`.as("event_type"),
          eventData: sql<string>`${JSON.stringify({ dispute_id: input.stripeDisputeId })}`.as(
            "event_data",
          ),
          outcome: sql<string>`${DISPUTE_ACCEPTED_OUTCOME}`.as("outcome"),
          outcomeAt: sql<number>`${input.acceptedAt.getTime()}`.as("outcome_at"),
          createdAt: sql<number>`${input.acceptedAt.getTime()}`.as("created_at"),
          idempotencyKey: sql<string>`${key}`.as("idempotency_key"),
          attributionKind: sql<null>`null`.as("attribution_kind"),
          attributedRef: sql<null>`null`.as("attributed_ref"),
        })
        .from(disputes)
        .where(
          and(
            eq(disputes.id, input.disputeId),
            eq(disputes.accountId, input.accountId),
            // Only a dispute the UPDATE above just resolved as lost records "accepted".
            eq(disputes.state, "resolved_lost"),
            eq(disputes.resolvedAt, input.acceptedAt),
          ),
        ),
    ),
  ];
}

/**
 * Stripe answered and refused: a 4xx other than a concurrent idempotent request
 * (409) or a rate limit (429), neither of which says what happened.
 */
export function isDefiniteRefusal(error: unknown): boolean {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  return (
    typeof status === "number" && status >= 400 && status < 500 && status !== 409 && status !== 429
  );
}

type CloseResult =
  | { ok: true }
  | { ok: false; refused: true; error: string }
  | { ok: false; refused: false };

async function closeDisputeWithClient(
  stripe: Stripe,
  stripeDisputeId: string,
  idempotencyKey: string,
): Promise<CloseResult> {
  try {
    await stripe.disputes.close(stripeDisputeId, {}, { idempotencyKey });
    return { ok: true };
  } catch (error) {
    if (isDefiniteRefusal(error)) {
      return {
        ok: false,
        refused: true,
        error: error instanceof Error ? error.message : "Stripe refused the request",
      };
    }
    console.error("dispute close at Stripe has an unknown result", error);
    return { ok: false, refused: false };
  }
}

/**
 * A database failure after Stripe closed the dispute says so: the merchant must not be told it failed when Stripe
 * has already conceded it.
 */
export async function acceptDispute(
  env: Env,
  input: AcceptDisputeInput,
  deps: { stripe?: Stripe } = {},
): Promise<AcceptDisputeResult> {
  if (!canApproveDispute(input.state as DisputeState)) {
    return { status: "error", message: ACCEPT_CLOSED_MESSAGE };
  }
  const stripe = deps.stripe ?? (await reachConnection(env, input.connection));
  // Read here, last before the close: an approval can land after the caller read the dispute, and its submission
  // would race the concession.
  const [approval] = await getDb(env)
    .select({ id: disputeApprovals.id })
    .from(disputeApprovals)
    .where(
      and(
        eq(disputeApprovals.disputeId, input.disputeId),
        eq(disputeApprovals.accountId, input.accountId),
      ),
    )
    .limit(1);
  if (approval) {
    return { status: "error", message: ACCEPT_APPROVED_MESSAGE };
  }
  const closed = await closeDisputeWithClient(
    stripe,
    input.stripeDisputeId,
    stripeCloseIdempotencyKey(input.disputeId),
  );
  if (!closed.ok) {
    return closed.refused
      ? {
          status: "error",
          message: `Stripe did not accept the dispute: ${closed.error}`,
        }
      : { status: "error", message: ACCEPT_UNKNOWN_MESSAGE };
  }

  try {
    await executeMoneyWrite(env, {
      accountId: input.accountId,
      idempotencyKey: acceptIdempotencyKey(input.disputeId),
      build: (db) => buildDisputeAcceptBatch(db, input),
    });
  } catch (err) {
    console.error("dispute accept write failed after Stripe closed it", err);
    return {
      status: "error",
      message:
        "Stripe accepted the dispute, but Foxhound could not record it yet. It will show as lost when Stripe sends the closing event.",
    };
  }
  return { status: "accepted" };
}
