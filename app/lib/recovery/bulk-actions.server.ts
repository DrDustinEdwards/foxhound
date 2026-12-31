import type { Db } from "~/db";
import { BULK_ACTION_CONCURRENCY, BULK_ACTION_MAX_PER_SUBMISSION } from "~/lib/constants";

import { dispatchManualAction, type ManualActionCommit } from "./manual-actions.server";
import { type ResendDeps, type TriggerDeps } from "./manual-action-deps.server";
import {
  isBulkActionIntent,
  toItemResult,
  type BulkActionRefusal,
  type BulkActionResult,
  type BulkItemResult,
} from "./bulk-results";
import { errorMessage, logEvent, scrubText } from "@dustinedwards/site-runtime/log";

// Fan-out and aggregation only: each id is an independent dispatchManualAction, so one failure rolls back no other.

/** The limit bounds the reads and subrequest burst in one Worker invocation; the money-write DO serializes commits. */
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
  /** The step each row showed, so a repeated trigger does not run the one after it. */
  stepOf?: (id: string) => unknown;
  commit: ManualActionCommit;
  trigger: TriggerDeps;
  resend: ResendDeps;
  now?: Date;
}

/**
 * An unknown intent, an empty set or one over the ceiling is refused whole, on the server too. A set is never
 * trimmed, which would act on payments the merchant never chose.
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

  // One payment that throws is its own failed row: the others' results, some already acted on, are still reported.
  const results = await mapWithConcurrency(ids, BULK_ACTION_CONCURRENCY, (id) =>
    dispatchManualAction({
      db: input.db,
      accountId: input.accountId,
      failedPaymentId: id,
      intent: input.intent,
      step: input.stepOf?.(id),
      commit: input.commit,
      trigger: input.trigger,
      resend: input.resend,
      now: input.now,
    }).then(
      (outcome) => toItemResult(id, outcome),
      (error: unknown): BulkItemResult => {
        logEvent(
          "bulk_action_threw",
          { intent: input.intent, id, error: scrubText(errorMessage(error)) },
          { level: "error" },
        );
        return { id, ok: false, reason: "unexpected", detail: null };
      },
    ),
  );

  return { intent: input.intent, results };
}
