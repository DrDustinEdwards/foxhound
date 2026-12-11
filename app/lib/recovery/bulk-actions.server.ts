import type { Db } from "~/db";
import { BULK_ACTION_CONCURRENCY, BULK_ACTION_MAX_PER_SUBMISSION } from "~/lib/constants";

import { dispatchManualAction, type ManualActionCommit } from "./manual-actions.server";
import { type ResendDeps, type TriggerDeps } from "./manual-action-deps.server";
import {
  isBulkActionIntent,
  toItemResult,
  type BulkActionRefusal,
  type BulkActionResult,
} from "./bulk-results";

// Bulk actions are fan-out and aggregation only: every per-payment rule belongs to dispatchManualAction, called
// once per id, so ten payments are ten independent operations and one failure rolls back none of the others.

/**
 * Run `task` over `items` with at most `limit` in flight. The money-write DO serializes the commits anyway; the
 * limit bounds the reads and the subrequest burst inside one Worker invocation.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await task(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

export interface RunBulkActionInput {
  db: Db;
  accountId: string;
  intent: string;
  ids: readonly string[];
  commit: ManualActionCommit;
  trigger: TriggerDeps;
  resend: ResendDeps;
  now?: Date;
}

/**
 * Fan one intent out over many payments and report what happened to each. An unknown intent, an empty set and a
 * set over the ceiling are refused whole, here and not only in the browser, before any payment is touched; a set
 * is never trimmed, which would act on payments the merchant never chose.
 */
export async function runBulkAction(
  input: RunBulkActionInput,
): Promise<BulkActionResult | BulkActionRefusal> {
  const ids = [...new Set(input.ids)];
  if (!isBulkActionIntent(input.intent)) {
    return {
      refused: "unknown_intent",
      submitted: ids.length,
      ceiling: BULK_ACTION_MAX_PER_SUBMISSION,
    };
  }
  if (ids.length === 0) {
    return { refused: "empty", submitted: 0, ceiling: BULK_ACTION_MAX_PER_SUBMISSION };
  }
  if (ids.length > BULK_ACTION_MAX_PER_SUBMISSION) {
    return {
      refused: "over_ceiling",
      submitted: ids.length,
      ceiling: BULK_ACTION_MAX_PER_SUBMISSION,
    };
  }

  const results = await mapWithConcurrency(ids, BULK_ACTION_CONCURRENCY, async (id) => {
    const outcome = await dispatchManualAction({
      db: input.db,
      accountId: input.accountId,
      failedPaymentId: id,
      intent: input.intent,
      commit: input.commit,
      trigger: input.trigger,
      resend: input.resend,
      now: input.now,
    });
    return toItemResult(id, outcome);
  });

  return { intent: input.intent, results };
}
