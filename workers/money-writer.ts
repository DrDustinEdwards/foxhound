import { DurableObject } from "cloudflare:workers";

import {
  SerialMoneyCommitter,
  type CommitRequest,
  type CommitResult,
} from "~/lib/money/serializer";

// Per-account money-write Durable Object, addressed by idFromName(accountId): one account's money
// writes are committed one at a time as atomic D1 batches, and different accounts run in parallel
// (docs/engine/money-writes.md). It receives already-compiled { sql, params } statements, so no
// closures or Drizzle internals cross the RPC boundary, and owns nothing but serialization,
// idempotency bookkeeping and the atomic batch.
export class MoneyWriteDurableObject extends DurableObject<Env> {
  private readonly committer: SerialMoneyCommitter;

  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.committer = new SerialMoneyCommitter({
      hasSeen: async (key) => (await state.storage.get<boolean>(seenKey(key))) === true,
      markSeen: async (key) => {
        await state.storage.put(seenKey(key), true);
      },
      runBatch: async (statements) => {
        if (statements.length === 0) return [];
        // D1 batch() runs the statements in a single implicit transaction: all
        // commit or none do.
        const results = await env.DB.batch(
          statements.map((s) => env.DB.prepare(s.sql).bind(...s.params)),
        );
        return results.map((r) => (typeof r.meta?.changes === "number" ? r.meta.changes : 0));
      },
    });
  }

  /** Commit one money write for this account. Idempotent on request.idempotencyKey. */
  commit(request: CommitRequest): Promise<CommitResult> {
    return this.committer.commit(request);
  }
}

function seenKey(idempotencyKey: string): string {
  return `idem:${idempotencyKey}`;
}
