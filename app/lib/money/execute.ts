import { moneyWriterOf } from "~/lib/bindings.server";
import { getDb, moneyWriteKeys } from "~/db";
import type { MoneyWrite } from "~/db/money-write";

import type { CommitResult, CompiledStatement } from "./serializer";

// The single entry point every money write rides: it compiles the caller's Drizzle batch and hands it to this
// account's money-write Durable Object, which serializes and commits it atomically. See docs/engine/money-writes.md.

interface SqlWrapper {
  toSQL(): { sql: string; params: unknown[] };
}

export async function executeMoneyWrite(env: Env, write: MoneyWrite): Promise<CommitResult> {
  const db = getDb(env);
  // The write's key rides in its own batch, so the key and the data commit together: a write whose Durable Object lost
  // the "seen" mark after its batch landed is refused by this row and reported as a replay.
  const batch = [
    ...write.build(db),
    db
      .insert(moneyWriteKeys)
      .values({ scope: write.accountId, key: write.idempotencyKey, createdAt: new Date() }),
  ];
  const statements: CompiledStatement[] = batch.map((item) => {
    const { sql, params } = (item as unknown as SqlWrapper).toSQL();
    return { sql, params };
  });

  const ns = moneyWriterOf(env);
  if (!ns) {
    throw new Error("Durable Object binding 'MONEY_WRITER' is not available in this environment");
  }
  const stub = ns.get(ns.idFromName(write.accountId));
  return stub.commit({ idempotencyKey: write.idempotencyKey, statements });
}
