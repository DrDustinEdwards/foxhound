import { formatMoney, moneyInputValue } from "@dustinedwards/site-runtime/money";
import { and, desc, eq, isNotNull, isNull, type SQL, sql } from "drizzle-orm";

import {
  disputes,
  emailSends,
  expiringCardAlerts,
  failedPayments,
  recoveredPayments,
  recoverySteps,
  winBackSequences,
  type Db,
} from "~/db";
import { byAccountActive } from "~/db/scope";
import { openPath } from "~/lib/nav/open-path";

import type { EventType, PROGRESS } from "./events";

// What a connected tool is told: the subject as it stands when the event is sent, so a customer erased in between is
// already blank. Amounts are in the currency's minor unit, as Stripe sends them, with the same amount written out.

const iso = (at: Date | null) => at?.toISOString() ?? null;

const customer = (row: {
  stripeCustomerId: string | null;
  customerEmail: string | null;
  customerName: string | null;
}) => ({
  id: row.stripeCustomerId || null,
  email: row.customerEmail || null,
  name: row.customerName || null,
});

const money = (cents: number, currency: string) => ({
  amount: cents,
  currency: currency.toLowerCase(),
  amount_text: formatMoney(cents, currency),
  /** Whole units, for a spreadsheet: "24.00". */
  amount_decimal: moneyInputValue(cents, currency),
});

export interface EventData {
  object: "payment" | "dispute" | "card" | "win_back";
  id: string;
  customer: ReturnType<typeof customer>;
  /** Its page in Foxhound. */
  url: string;
  [field: string]: unknown;
}

export interface OutboundEvent {
  id: string;
  type: EventType | typeof PROGRESS | "test";
  occurredAt: Date;
  data: EventData | { message: string };
}

type Read = (db: Db, accountId: string, origin: string, id: string) => Promise<EventData | null>;

const payment: Read = async (db, accountId, origin, id) => {
  const [row] = await db
    .select()
    .from(failedPayments)
    .where(
      and(
        byAccountActive(failedPayments.accountId, failedPayments.deletedAt, accountId),
        eq(failedPayments.id, id),
      ),
    )
    .limit(1);
  if (!row) return null;
  const [paid] = await db
    .select({
      cents: recoveredPayments.amountCents,
      currency: recoveredPayments.currency,
      at: recoveredPayments.recoveredAt,
    })
    .from(recoveredPayments)
    .where(
      and(
        byAccountActive(recoveredPayments.accountId, recoveredPayments.deletedAt, accountId),
        eq(recoveredPayments.failedPaymentId, id),
      ),
    )
    .orderBy(recoveredPayments.recoveredAt)
    .limit(1);
  return {
    object: "payment",
    id,
    status: row.status,
    ...money(row.amountCents, row.currency),
    customer: customer(row),
    /** The invoice (in_...), or the PaymentIntent (pi_...) of a one-time payment. */
    stripe_id: row.stripeInvoiceId,
    plan: row.planName,
    decline_code: row.declineCode,
    decline_category: row.declineCategory,
    failed_at: iso(row.detectedAt),
    recovered_at: iso(paid?.at ?? null),
    recovered: paid ? money(paid.cents, paid.currency) : null,
    url: `${origin}${openPath(accountId, `/recovery/payments/${id}`)}`,
  };
};

const dispute: Read = async (db, accountId, origin, id) => {
  const [row] = await db
    .select()
    .from(disputes)
    .where(and(eq(disputes.accountId, accountId), eq(disputes.id, id)))
    .limit(1);
  if (!row) return null;
  return {
    object: "dispute",
    id,
    status: row.state,
    ...money(row.amountCents, row.currency),
    customer: customer(row),
    stripe_id: row.stripeDisputeId,
    reason: row.reason,
    respond_by: iso(row.evidenceDeadline),
    opened_at: iso(row.createdAt),
    submitted_at: iso(row.submittedAt),
    resolved_at: iso(row.resolvedAt),
    url: `${origin}${openPath(accountId, `/disputes/${id}`)}`,
  };
};

const card: Read = async (db, accountId, origin, id) => {
  const [row] = await db
    .select()
    .from(expiringCardAlerts)
    .where(
      and(
        byAccountActive(expiringCardAlerts.accountId, expiringCardAlerts.deletedAt, accountId),
        eq(expiringCardAlerts.id, id),
      ),
    )
    .limit(1);
  if (!row) return null;
  return {
    object: "card",
    id,
    customer: customer(row),
    brand: row.cardBrand,
    last4: row.cardLast4,
    expires_month: row.expiresMonth,
    expires_year: row.expiresYear,
    url: `${origin}${openPath(accountId, "/recovery/expiring-cards")}`,
  };
};

const winBack: Read = async (db, accountId, origin, id) => {
  const [row] = await db
    .select()
    .from(winBackSequences)
    .where(and(eq(winBackSequences.accountId, accountId), eq(winBackSequences.id, id)))
    .limit(1);
  if (!row) return null;
  return {
    object: "win_back",
    id,
    customer: customer(row),
    ...(row.amountCents !== null && row.currency ? money(row.amountCents, row.currency) : {}),
    plan: row.planName,
    canceled_at: iso(row.createdAt),
    returned_at: iso(row.reactivatedAt),
    url: `${origin}${openPath(accountId, "/recovery/winback")}`,
  };
};

const READERS = { payment, dispute, card, customer: winBack } as const;

/** The subject of an event, read for its account; null when it is gone. */
export function readEventData(
  db: Db,
  accountId: string,
  origin: string,
  type: EventType | typeof PROGRESS,
  subjectId: string,
): Promise<EventData | null> {
  const [family] = type.split(".") as [keyof typeof READERS];
  return READERS[family](db, accountId, origin, subjectId);
}

/** The newest subjects an event of this type would have named, each at the time it happened, so a tool being set up sees
 *  the account's own data. */
export async function recentSubjects(db: Db, accountId: string, type: EventType, limit: number) {
  const { detectedAt, resolvedAt: closedAt } = failedPayments;
  const payments = (status?: string, at: SQL<Date> = sql`${detectedAt}`.mapWith(detectedAt)) =>
    db
      .select({ id: failedPayments.id, at })
      .from(failedPayments)
      .where(
        and(
          byAccountActive(failedPayments.accountId, failedPayments.deletedAt, accountId),
          eq(failedPayments.isRenewalNoise, false),
          status === undefined ? undefined : eq(failedPayments.status, status),
        ),
      )
      .orderBy(desc(at))
      .limit(limit);
  const closed = sql<Date>`coalesce(${closedAt}, ${detectedAt})`.mapWith(detectedAt);
  const disputesIn = (
    state?: string,
    happened?: typeof disputes.submittedAt | typeof disputes.resolvedAt,
  ) => {
    const at = sql<Date>`coalesce(${happened ?? null}, ${disputes.createdAt})`.mapWith(
      disputes.createdAt,
    );
    return db
      .select({ id: disputes.id, at })
      .from(disputes)
      .where(
        and(
          eq(disputes.accountId, accountId),
          state === undefined ? undefined : eq(disputes.state, state),
        ),
      )
      .orderBy(desc(at))
      .limit(limit);
  };
  switch (type) {
    case "payment.failed":
      return payments();
    case "payment.email_sent": {
      const at = sql<Date>`max(${emailSends.sentAt})`.mapWith(emailSends.createdAt);
      return db
        .select({ id: recoverySteps.failedPaymentId, at })
        .from(emailSends)
        .innerJoin(recoverySteps, eq(recoverySteps.id, emailSends.recoveryStepId))
        .where(and(eq(emailSends.accountId, accountId), eq(emailSends.status, "sent")))
        .groupBy(recoverySteps.failedPaymentId)
        .orderBy(desc(at))
        .limit(limit);
    }
    case "payment.recovered":
      return payments("recovered", closed);
    case "payment.unrecovered":
      return payments("failed_unrecovered", closed);
    case "payment.stopped":
      return payments("cancelled", closed);
    case "dispute.opened":
      return disputesIn();
    case "dispute.due_soon":
      return disputesIn("pending_review");
    case "dispute.submitted":
      return disputesIn("submitted", disputes.submittedAt);
    case "dispute.won":
      return disputesIn("resolved_won", disputes.resolvedAt);
    case "dispute.lost":
      return disputesIn("resolved_lost", disputes.resolvedAt);
    case "card.expiring":
      return db
        .select({ id: expiringCardAlerts.id, at: expiringCardAlerts.createdAt })
        .from(expiringCardAlerts)
        .where(
          and(
            eq(expiringCardAlerts.accountId, accountId),
            isNull(expiringCardAlerts.deletedAt),
            eq(expiringCardAlerts.reason, "card_expiring"),
          ),
        )
        .orderBy(desc(expiringCardAlerts.createdAt))
        .limit(limit);
    case "customer.won_back":
      return db
        .select({
          id: winBackSequences.id,
          at: sql<Date>`${winBackSequences.reactivatedAt}`.mapWith(winBackSequences.createdAt),
        })
        .from(winBackSequences)
        .where(
          and(eq(winBackSequences.accountId, accountId), isNotNull(winBackSequences.reactivatedAt)),
        )
        .orderBy(desc(winBackSequences.reactivatedAt))
        .limit(limit);
  }
}
