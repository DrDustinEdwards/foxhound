import { DurableObject } from "cloudflare:workers";

import { createCreditNote, type CreditNoteInput } from "~/lib/billing/stripe-invoice";
import {
  refreshStoredTokens,
  type AppCredential,
  type RefreshedTokens,
} from "~/lib/stripe-app/tokens.server";
import {
  SerialMoneyCommitter,
  serialQueue,
  type CommitRequest,
  type CommitResult,
} from "~/lib/money/serializer";

// Addressed by idFromName(accountId): one account's money writes commit one at a time as atomic D1 batches; accounts run in parallel (docs/engine/money-writes.md). It takes compiled { sql, params }, so no closures cross the RPC boundary.
export class MoneyWriteDurableObject extends DurableObject<Env> {
  private readonly committer: SerialMoneyCommitter;
  private readonly refreshes = serialQueue();
  private readonly creditNotes = serialQueue();

  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.committer = new SerialMoneyCommitter({
      hasSeen: async (key) => (await state.storage.get<boolean>(seenKey(key))) === true,
      markSeen: async (key) => {
        await state.storage.put(seenKey(key), true);
      },
      runBatch: async (statements) => {
        if (statements.length === 0) return [];
        // D1 batch() is one transaction: all commit or none do.
        const results = await env.DB.batch(
          statements.map((s) => env.DB.prepare(s.sql).bind(...s.params)),
        );
        return results.map((r) => (typeof r.meta?.changes === "number" ? r.meta.changes : 0));
      },
    });
  }

  /** Idempotent on request.idempotencyKey. */

  commit(request: CommitRequest): Promise<CommitResult> {
    return this.committer.commit(request);
  }

  /** One credit note at a time for the account: each reads what Stripe already holds for the fee line and creates the rest, so two at once would both create from the same reading. */
  createCreditNote(input: CreditNoteInput): Promise<{ creditNoteId: string }> {
    return this.creditNotes(() => createCreditNote(this.env, input));
  }

  /** One Stripe App token refresh at a time: each rolls the refresh token, so two at once leave one with a dead one. */
  refreshAppToken(c: AppCredential, now: number, early: boolean): Promise<RefreshedTokens> {
    return this.refreshes(() => refreshStoredTokens(this.env, c, now, early));
  }
}

function seenKey(idempotencyKey: string): string {
  return `idem:${idempotencyKey}`;
}
