// Revoking the anonymous audit's Stripe grant when its window ends.
//
// Stripe gives the read_only Connect scope only to Extensions
// (https://docs.stripe.com/connect/oauth-changes-for-standard-platforms), so
// the audit asks for read_write like /connect does (STRIPE_AUDIT_SCOPE). A
// read_write grant left standing on a stranger's Stripe account after a free
// audit is more access than the audit needs, so Foxhound revokes it itself once
// the grant cookie's life (AUDIT_TOKEN_TTL_SECONDS) is over.

import { logEvent } from "@dustinedwards/site-runtime/log";

import { getDb } from "~/db";
import { AUDIT_TOKEN_TTL_SECONDS } from "~/lib/stripe/constants";
import { deauthorizeConnectedAccount } from "~/lib/stripe/connect";
import { findLiveAttachment } from "~/lib/stripe/connections.server";

/**
 * Marks a revoke message on the shared AUDIT_QUEUE, beside the monthly audit's.
 */
const AUDIT_GRANT_REVOKE_KIND = "audit-grant-revoke";

interface AuditGrantRevokeMessage {
  kind: typeof AUDIT_GRANT_REVOKE_KIND;
  stripeAccountId: string;
  /** How many times the revoke has been queued again after failing; absent on the first. */
  round?: number;
}

/** A revoke Stripe keeps failing is queued again every 12 hours (the queue's longest delay) for a week. */
const REVOKE_AGAIN_SECONDS = 12 * 60 * 60;
const REVOKE_ROUNDS = 14;

type AuditGrantRevokeOutcome = "revoked" | "skipped_live_connection" | "failed";

/** The message body, or null when it is not a revoke message. */
export function parseAuditGrantRevokeMessage(body: unknown): AuditGrantRevokeMessage | null {
  if (typeof body !== "object" || body === null) return null;
  const { kind, stripeAccountId, round } = body as Record<string, unknown>;
  if (kind !== AUDIT_GRANT_REVOKE_KIND) return null;
  if (typeof stripeAccountId !== "string" || !stripeAccountId.startsWith("acct_")) return null;
  return { kind, stripeAccountId, round: typeof round === "number" ? round : 0 };
}

/**
 * Queue the revoke for when the audit's window ends. Throws if the send fails,
 * so the callback can refuse the run rather than leave a grant nobody revokes.
 */
export async function scheduleAuditGrantRevoke(env: Env, stripeAccountId: string): Promise<void> {
  await env.AUDIT_QUEUE.send(
    { kind: AUDIT_GRANT_REVOKE_KIND, stripeAccountId } satisfies AuditGrantRevokeMessage,
    { delaySeconds: AUDIT_TOKEN_TTL_SECONDS },
  );
}

/**
 * Revoke the audit grant unless a Foxhound account holds that Stripe account
 * live right now. Never throws for a Stripe failure; reports "failed".
 */
export async function revokeAuditGrant(
  env: Env,
  stripeAccountId: string,
): Promise<AuditGrantRevokeOutcome> {
  const live = await findLiveAttachment(getDb(env), stripeAccountId, [], { grantOnly: true });
  if (live.status !== "unattached") return "skipped_live_connection";
  const result = await deauthorizeConnectedAccount(env, stripeAccountId);
  return result.ok ? "revoked" : "failed";
}

/** One delivered revoke message, and what the queue should do with it. */
export async function processAuditGrantRevokeMessage(
  env: Env,
  message: AuditGrantRevokeMessage,
  attempts: number,
): Promise<"ack" | "retry"> {
  let outcome: AuditGrantRevokeOutcome;
  try {
    outcome = await revokeAuditGrant(env, message.stripeAccountId);
  } catch {
    // A D1 read that threw. The error object is not logged: nothing in this
    // path holds a token, but the line stays fixed like the callback's.
    outcome = "failed";
  }
  if (outcome !== "failed") {
    console.info(`audit grant revoke: ${outcome}`);
    return "ack";
  }
  if (attempts <= 1) {
    console.error("audit grant revoke: failed, retrying once");
    return "retry";
  }
  // Not dropped: a read_write grant would stay on a stranger's Stripe account with nothing left to revoke it.
  const round = (message.round ?? 0) + 1;
  if (round > REVOKE_ROUNDS) {
    logEvent("audit_grant_revoke_gave_up", { rounds: REVOKE_ROUNDS }, { level: "error" });
    return "ack";
  }
  logEvent("audit_grant_revoke_queued_again", { round }, { level: "error" });
  try {
    await env.AUDIT_QUEUE.send({ ...message, round } satisfies AuditGrantRevokeMessage, {
      delaySeconds: REVOKE_AGAIN_SECONDS,
    });
    return "ack";
  } catch {
    return "retry";
  }
}
