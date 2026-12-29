import { formatMoney, moneyInputValue } from "@dustinedwards/site-runtime/money";
import { and, desc, eq, inArray, isNotNull, isNull, type SQL } from "drizzle-orm";

import {
  disputes,
  expiringCardAlerts,
  failedPayments,
  recoveredPayments,
  recoverySteps,
  winBackSequences,
  type Db,
} from "~/db";
import { byAccountActive } from "~/db/scope";
import { openPath } from "~/lib/nav/open-path";

import type { EventType } from "./events";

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
  type: EventType | "test";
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
  type: EventType,
  subjectId: string,
): Promise<EventData | null> {
  const [family] = type.split(".") as [keyof typeof READERS];
  return READERS[family](db, accountId, origin, subjectId);
}

const RECENT = 3;

/** The newest subjects an event of this type would have named, so a tool being set up sees the account's own data. */
export async function recentSubjects(db: Db, accountId: string, type: EventType) {
  const payments = (...where: (SQL | undefined)[]) =>
    db
      .select({ id: failedPayments.id, at: failedPayments.detectedAt })
      .from(failedPayments)
      .where(
        and(
          byAccountActive(failedPayments.accountId, failedPayments.deletedAt, accountId),
          eq(failedPayments.isRenewalNoise, false),
          ...where,
        ),
      )
      .orderBy(desc(failedPayments.detectedAt))
      .limit(RECENT);
  const disputesIn = (...states: string[]) =>
    db
      .select({ id: disputes.id, at: disputes.createdAt })
      .from(disputes)
      .where(
        and(
          eq(disputes.accountId, accountId),
          states.length > 0 ? inArray(disputes.state, states) : undefined,
        ),
      )
      .orderBy(desc(disputes.createdAt))
      .limit(RECENT);
  switch (type) {
    case "payment.failed":
      return payments();
    case "payment.email_sent":
      return payments(
        inArray(
          failedPayments.id,
          db
            .select({ id: recoverySteps.failedPaymentId })
            .from(recoverySteps)
            .where(
              and(eq(recoverySteps.accountId, accountId), eq(recoverySteps.result, "email_sent")),
            ),
        ),
      );
    case "payment.recovered":
      return payments(eq(failedPayments.status, "recovered"));
    case "payment.unrecovered":
      return payments(eq(failedPayments.status, "failed_unrecovered"));
    case "payment.stopped":
      return payments(eq(failedPayments.status, "cancelled"));
    case "dispute.opened":
      return disputesIn();
    case "dispute.submitted":
      return disputesIn("submitted");
    case "dispute.won":
      return disputesIn("resolved_won");
    case "dispute.lost":
      return disputesIn("resolved_lost");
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
        .limit(RECENT);
    case "customer.won_back":
      return db
        .select({ id: winBackSequences.id, at: winBackSequences.createdAt })
        .from(winBackSequences)
        .where(
          and(eq(winBackSequences.accountId, accountId), isNotNull(winBackSequences.reactivatedAt)),
        )
        .orderBy(desc(winBackSequences.reactivatedAt))
        .limit(RECENT);
  }
}
