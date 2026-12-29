import { errorMessage } from "@dustinedwards/site-runtime/log";

// The serialization core (workers/money-writer.ts supplies D1 and storage). One account's DO runs one commit at a
// time. The DB's UNIQUE keys are the exactly-once guarantee, the write's own row in money_write_keys among them; the
// storage "seen" set is only a fast path, and a batch that fails otherwise is not marked seen, so a retry is safe.
// See docs/engine/money-writes.md.

export interface CompiledStatement {
  sql: string;
  params: unknown[];
}

export interface CommitRequest {
  idempotencyKey: string;
  statements: CompiledStatement[];
}

export interface CommitResult {
  applied: boolean;
  /** Rows changed per statement, to tell a real change from a zero-row no-op. */
  changes?: number[];
}

export interface CommitterDeps {
  hasSeen(idempotencyKey: string): Promise<boolean>;
  markSeen(idempotencyKey: string): Promise<void>;
  /** ONE atomic batch; throws on any failure. */
  runBatch(statements: CompiledStatement[]): Promise<number[] | void>;
}

export function isUniqueConstraintError(err: unknown): boolean {
  const message = errorMessage(err);
  return /UNIQUE constraint failed|PRIMARY KEY constraint failed/i.test(message);
}

/** E.g. "outcomes.idempotency_key" or "t.a, t.b"; "unknown" when absent. */
function constraintName(err: unknown): string {
  const message = errorMessage(err);
  return (
    /constraint failed:\s*([\w.,\s]+)/i.exec(message)?.[1]?.trim().replace(/\s+/g, " ") ?? "unknown"
  );
}

/** The designed replay keys, and only these: a refusal on one is a re-delivery, so `applied: false`. Any other
 *  unique key is a real conflict and throws, or a caller would read it as "already done". Named as SQLite names
 *  them; add a unique index here when a money batch relies on it for exactly-once. */
const REPLAY_KEYS: ReadonlySet<string> = new Set([
  // Every write's own key (executeMoneyWrite).
  "money_write_keys.scope, money_write_keys.key",
  "outcomes.idempotency_key",
  "webhook_events.stripe_event_id",
  "billing_invoices.idempotency_key",
  "billing_line_items.recovered_payment_id",
  "billing_line_items.dispute_id",
  "billing_line_items.credits_line_item_id",
  "engagement_events.idempotency_key",
  "email_sends.idempotency_key",
  "account_first_creations.user_id",
  "failed_payments.stripe_invoice_id",
  "disputes.stripe_dispute_id",
  "dispute_balance_transactions.stripe_balance_transaction_id",
  "dispute_approvals.dispute_id",
  "early_fraud_warnings.account_id, early_fraud_warnings.stripe_warning_id",
  "subscription_changes.stripe_event_id, subscription_changes.kind",
  "win_back_sequences.stripe_subscription_id",
  "customer_context.account_id, customer_context.stripe_customer_id",
  // Per account, as migration 0110 makes them. The single-id names stay: 0110 is run by hand, so code and schema
  // can meet in either order.
  "webhook_events.stripe_event_id, webhook_events.account_id",
  "failed_payments.account_id, failed_payments.stripe_invoice_id",
  "disputes.account_id, disputes.stripe_dispute_id",
  "dispute_balance_transactions.account_id, dispute_balance_transactions.stripe_balance_transaction_id",
  "subscription_changes.account_id, subscription_changes.stripe_event_id, subscription_changes.kind",
  "win_back_sequences.account_id, win_back_sequences.stripe_subscription_id",
]);

function isReplayConstraintError(err: unknown): boolean {
  return isUniqueConstraintError(err) && REPLAY_KEYS.has(constraintName(err));
}

export function isConstraintOn(err: unknown, key: string): boolean {
  return isUniqueConstraintError(err) && constraintName(err) === key;
}

/** Runs tasks one at a time, in call order. A failed task never blocks the next. */
export function serialQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (task) => {
    const run = tail.then(task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

export class SerialMoneyCommitter {
  private readonly queue = serialQueue();

  constructor(private readonly deps: CommitterDeps) {}

  commit(request: CommitRequest): Promise<CommitResult> {
    return this.queue(() => this.doCommit(request));
  }

  private async doCommit(request: CommitRequest): Promise<CommitResult> {
    if (await this.deps.hasSeen(request.idempotencyKey)) {
      return { applied: false };
    }

    let changes: number[] | void;
    try {
      changes = await this.deps.runBatch(request.statements);
    } catch (err) {
      if (isReplayConstraintError(err)) {
        // Not marked seen: the DB stays the authority.
        return { applied: false };
      }
      if (isUniqueConstraintError(err)) {
        // Throws, so a webhook answers 500 and Stripe retries. No values logged.
        console.warn("money write refused on a non-replay unique key:", constraintName(err));
      }
      throw err;
    }

    await this.deps.markSeen(request.idempotencyKey);
    return changes ? { applied: true, changes } : { applied: true };
  }
}
