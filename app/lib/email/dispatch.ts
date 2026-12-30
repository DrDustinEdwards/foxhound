import { sha256Hex } from "@dustinedwards/site-runtime/encoding";
import { inList } from "@dustinedwards/site-runtime/d1";
import { logEvent } from "@dustinedwards/site-runtime/log";
import { and, eq, exists, inArray, isNotNull, isNull, notExists, or } from "drizzle-orm";

import type { Db } from "~/db";
import {
  accounts,
  getDb,
  emailOptOuts,
  emailSends,
  emailSuppressions,
  stripeConnections,
} from "~/db";
import { isUniqueConstraintError } from "~/lib/money/serializer";

import { redact } from "@dustinedwards/site-runtime/email";
import { sendJobEmail } from "./send";
import { accountsOfSameMerchant, suppressionAccount } from "./suppression";
import type { OutboundEmailJob } from "./types";

// Gates -> send claim -> send -> email_sends log. Callers send inline (no queue); a retry is their next attempt.

export type EmailSendStatus =
  | "sent"
  | "suppressed"
  | "failed"
  | "blocked"
  | "pending"
  | "duplicate";

/** Thrown before any claim: a job with no idempotency key fails closed. */
const SEND_CLAIM_MISSING_KEY_ERROR = "email job has no idempotency key";

/** email_sends.error for a send the live-send flag refused; stable so the count is one WHERE clause. */
export const LIVE_SENDS_DISABLED_ERROR = "live sends are disabled for this account";

export interface EmailJobResult {
  status: EmailSendStatus;
  providerMessageId: string | null;
  error: string | null;
  retryable: boolean;
}

export function hashRecipient(email: string): Promise<string> {
  return sha256Hex(email.trim().toLowerCase());
}

export function buildEmailSendRow(
  db: Db,
  input: {
    job: OutboundEmailJob;
    status: EmailSendStatus;
    providerMessageId: string | null;
    error: string | null;
    recipientHash: string;
    now: Date;
    /** Only the claim row sets it: a blocked row with a key would make a later switch-on skip the send forever. */
    idempotencyKey?: string | null;
  },
) {
  return db.insert(emailSends).values({
    idempotencyKey: input.idempotencyKey ?? null,
    accountId: input.job.accountId,
    recoveryStepId: input.job.recoveryStepId ?? null,
    winBackStepId: input.job.winBackStepId ?? null,
    template: input.job.template,
    recipientHash: input.recipientHash,
    status: input.status,
    providerMessageId: input.providerMessageId,
    error: input.error,
    sentAt: input.status === "sent" ? input.now : null,
    cronRunId: input.job.cronRunId ?? null,
    createdAt: input.now,
  });
}

/**
 * A suppressed recipient is a terminal success; a send failure is retryable.
 */
export async function processEmailJob(
  env: Env,
  job: OutboundEmailJob,
  gates?: SendGates,
): Promise<EmailJobResult> {
  const db = getDb(env);
  const now = new Date();
  const recipientHash = await hashRecipient(job.to);
  const gate = gates ?? (await SendGates.read(env, [job]));

  if (gate.suppressed(job)) {
    await logSend(db, {
      job,
      status: "suppressed",
      providerMessageId: null,
      error: null,
      recipientHash,
      now,
    });
    return { status: "suppressed", providerMessageId: null, error: null, retryable: false };
  }

  // Live-send gate (per account, default OFF, else every eligible account would mail at once). Preview mail and
  // liveSendGate "skip" (platform-to-merchant) are not held.
  if (job.audience !== "preview" && job.liveSendGate !== "skip" && !gate.liveSends(job)) {
    await logSend(db, {
      job,
      status: "blocked",
      providerMessageId: null,
      error: LIVE_SENDS_DISABLED_ERROR,
      recipientHash,
      now,
    });
    return {
      status: "blocked",
      providerMessageId: null,
      error: LIVE_SENDS_DISABLED_ERROR,
      retryable: true,
    };
  }

  // Claim written BEFORE the provider call, so a dying worker leaves evidence. The unique index is the guard, not a
  // read. A denied claim is `duplicate`, non-retryable: reporting failure would retry with a fresh key and send the
  // email the claim prevents.
  const claimed = await claimSend(db, { job, recipientHash, now });
  if (!claimed) {
    return { status: "duplicate", providerMessageId: null, error: null, retryable: false };
  }

  let providerMessageId: string | null;
  try {
    ({ providerMessageId } = await sendJobEmail(env, job));
  } catch (err) {
    const error = redact(err instanceof Error ? err.message : "send failed", job.redact);
    // The row stays `pending`: `failed` would assert no mail left, and a provider can throw after accepting.
    await recordClaimError(db, job.idempotencyKey, error);
    return { status: "failed", providerMessageId: null, error, retryable: true };
  }
  try {
    await flipClaimToSent(db, job.idempotencyKey, providerMessageId, now);
  } catch (err) {
    // The mail has left, so this is no send failure: the claim stays `pending` with no error, which nobody retries.
    logEvent("email_sent_not_logged", { error: err }, { level: "error" });
  }
  return { status: "sent", providerMessageId, error: null, retryable: false };
}

/**
 * False means the unique index refused it, the only error swallowed; anything else fails CLOSED.
 */
async function claimSend(
  db: Db,
  input: {
    job: OutboundEmailJob;
    recipientHash: string;
    now: Date;
  },
): Promise<boolean> {
  // Fail closed on a missing key: an empty key would collide with every other keyless send.
  if (!input.job.idempotencyKey || !input.job.idempotencyKey.trim()) {
    throw new Error(SEND_CLAIM_MISSING_KEY_ERROR);
  }
  try {
    await buildEmailSendRow(db, {
      job: input.job,
      status: "pending",
      providerMessageId: null,
      error: null,
      recipientHash: input.recipientHash,
      now: input.now,
      idempotencyKey: input.job.idempotencyKey,
    });
    return true;
  } catch (err) {
    if (!isUniqueConstraintError(err)) throw err;
    return retakeRefusedClaim(db, input.job.idempotencyKey, input.now);
  }
}

/**
 * `error IS NULL`: the worker never came back and may have sent, so nobody retries. `error IS NOT NULL`: the
 * provider refused, so retrying is safe (expiring-card, winback-step, recovery-notify depend on that). One
 * conditional UPDATE, so racing workers cannot both win. Residual: a provider that accepts then fails to answer
 * gets a second copy on retry.
 */
async function retakeRefusedClaim(db: Db, idempotencyKey: string, now: Date): Promise<boolean> {
  const retaken = await db
    .update(emailSends)
    .set({ status: "pending", error: null, createdAt: now })
    .where(and(eq(emailSends.idempotencyKey, idempotencyKey), isNotNull(emailSends.error)))
    .returning({ id: emailSends.id });
  return retaken.length === 1;
}

async function flipClaimToSent(
  db: Db,
  idempotencyKey: string,
  providerMessageId: string | null,
  now: Date,
): Promise<void> {
  await db
    .update(emailSends)
    .set({ status: "sent", providerMessageId, sentAt: now })
    .where(eq(emailSends.idempotencyKey, idempotencyKey));
}

async function recordClaimError(db: Db, idempotencyKey: string, error: string): Promise<void> {
  await db.update(emailSends).set({ error }).where(eq(emailSends.idempotencyKey, idempotencyKey));
}

/** The account's active Stripe connections in one mode, for the send gate below. */
function connectionsInMode(db: Db, livemode: boolean) {
  return db
    .select({ id: stripeConnections.id })
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.accountId, accounts.id),
        eq(stripeConnections.livemode, livemode),
        isNull(stripeConnections.disconnectedAt),
      ),
    );
}

type GatedJob = Pick<OutboundEmailJob, "to" | "accountId">;

/** One address as one account may not write to it. */
const optOutKey = (accountId: string, email: string) => `${accountId}:${email.toLowerCase()}`;

/**
 * Suppression (global, or this account's opt-out) and the account's live-send switch, read for a set of jobs in one
 * D1 batch; a suppression written mid-batch is honored from the next. Asking about an unread address or account
 * throws. Live sends fail closed. Auth mail (sendTransactionalEmail) is not gated, or merchants would be locked out.
 */
export class SendGates {
  readonly #emails: ReadonlySet<string>;
  readonly #accounts: ReadonlySet<string>;
  /** Addresses no account may write to, lowercase. */
  readonly #suppressed: ReadonlySet<string>;
  /** optOutKey of each opt-out. */
  readonly #optedOut: ReadonlySet<string>;
  readonly #live: ReadonlySet<string>;

  private constructor(
    emails: ReadonlySet<string>,
    accountIds: ReadonlySet<string>,
    suppressed: ReadonlySet<string>,
    optedOut: ReadonlySet<string>,
    live: ReadonlySet<string>,
  ) {
    this.#emails = emails;
    this.#accounts = accountIds;
    this.#suppressed = suppressed;
    this.#optedOut = optedOut;
    this.#live = live;
  }

  /** Both gates for every job in one D1 batch; each list is one bound parameter (inList). */
  static async read(env: Env, jobs: readonly GatedJob[]): Promise<SendGates> {
    const db = getDb(env);
    const emails = new Set(jobs.map((j) => j.to));
    const lowered = [...emails].map((e) => e.toLowerCase());
    const accountIds = new Set(jobs.flatMap((j) => (j.accountId ? [j.accountId] : [])));
    const [suppressed, optedOut, live] = await db.batch([
      db
        .select({
          email: emailSuppressions.email,
          accountId: suppressionAccount,
        })
        .from(emailSuppressions)
        .where(
          and(inList(emailSuppressions.email, lowered), isNotNull(emailSuppressions.suppressedAt)),
        ),
      db
        .select({ email: emailOptOuts.email, accountId: accounts.id })
        .from(accounts)
        .innerJoin(
          emailOptOuts,
          or(
            eq(emailOptOuts.accountId, accounts.id),
            inArray(emailOptOuts.accountId, accountsOfSameMerchant(db, accounts.id)),
          ),
        )
        .where(and(inList(accounts.id, [...accountIds]), inList(emailOptOuts.email, lowered))),
      db
        .select({ id: accounts.id })
        .from(accounts)
        .where(
          and(
            inList(accounts.id, [...accountIds]),
            eq(accounts.liveSendsEnabled, true),
            // A sandbox-only account (a Stripe App sandbox install gets its own account) never mails anyone,
            // whatever its switch says. An account with any live connection is not held back by a sandbox row.
            or(notExists(connectionsInMode(db, false)), exists(connectionsInMode(db, true))),
          ),
        ),
    ]);
    return new SendGates(
      emails,
      accountIds,
      new Set(suppressed.filter((r) => r.accountId === null).map((r) => r.email)),
      new Set(
        [...suppressed, ...optedOut].flatMap((r) =>
          r.accountId ? [optOutKey(r.accountId, r.email)] : [],
        ),
      ),
      new Set(live.map((r) => r.id)),
    );
  }

  suppressed(job: GatedJob): boolean {
    if (!this.#emails.has(job.to)) throw new Error("SendGates: this address was not read");
    return (
      this.#suppressed.has(job.to.toLowerCase()) ||
      (job.accountId !== null && this.#optedOut.has(optOutKey(job.accountId, job.to)))
    );
  }

  liveSends(job: GatedJob): boolean {
    if (!job.accountId) return false;
    if (!this.#accounts.has(job.accountId)) throw new Error("SendGates: this account was not read");
    return this.#live.has(job.accountId);
  }
}

async function logSend(db: Db, input: Parameters<typeof buildEmailSendRow>[1]): Promise<void> {
  try {
    await buildEmailSendRow(db, input);
  } catch {
    // The send log is best-effort; a logging failure must not re-send the email.
  }
}
