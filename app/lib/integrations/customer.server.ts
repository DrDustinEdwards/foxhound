import { humanize } from "@drdustinedwards/site-helpers/text";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import { formatDate } from "capsomer/behavior/time";
import { and, desc, eq, isNull, sql } from "drizzle-orm";

import { expiringCardAlerts, type Db } from "~/db";
import { FAILED_PAYMENT_STATUS_ACTIVE } from "~/lib/constants";
import { humanizeDisputeReason, isDisputeResolved } from "~/lib/disputes/labels";
import { emailPanel } from "~/lib/stripe-app/objects.server";
import type { PanelDispute, PanelRecovery } from "~/lib/stripe-app/panel-types";

import { paymentProgress, type PaymentProgress } from "./payment-progress.server";

/** What a helpdesk or Zapier shows about one customer, by email: their failed payments and disputes, newest first, and
 *  a card about to expire. `path`s become whole addresses. */
export async function customerByEmail(db: Db, accountId: string, origin: string, email: string) {
  const [{ recoveries, disputes }, [card]] = await Promise.all([
    emailPanel(db, accountId, email),
    db
      .select({
        brand: expiringCardAlerts.cardBrand,
        last4: expiringCardAlerts.cardLast4,
        month: expiringCardAlerts.expiresMonth,
        year: expiringCardAlerts.expiresYear,
      })
      .from(expiringCardAlerts)
      .where(
        and(
          eq(expiringCardAlerts.accountId, accountId),
          isNull(expiringCardAlerts.deletedAt),
          eq(expiringCardAlerts.reason, "card_expiring"),
          eq(sql`lower(${expiringCardAlerts.customerEmail})`, email.trim().toLowerCase()),
        ),
      )
      .orderBy(desc(expiringCardAlerts.createdAt))
      .limit(1),
  ]);
  const found = {
    payments: recoveries.map(({ path, ...payment }) => ({ ...payment, url: `${origin}${path}` })),
    disputes: disputes.map(({ path, ...dispute }) => ({ ...dispute, url: `${origin}${path}` })),
    expiringCard: card ?? null,
  };
  // The newest payment still being recovered is shown with its steps.
  const open = found.payments.find(({ status }) => status === FAILED_PAYMENT_STATUS_ACTIVE);
  const progress = open && (await paymentProgress(db, accountId, origin, open.id));
  return {
    ...found,
    lines: linesOf(found).map((line) =>
      progress && line.url === open.url ? { ...line, progress } : line,
    ),
  };
}

interface CustomerLine {
  title: string;
  detail: string;
  /** Its page in Foxhound. */
  url?: string;
  progress?: PaymentProgress;
}

/** The same as lines a chat or an inbox can show as they are. */
function linesOf({
  payments,
  disputes,
  expiringCard,
}: {
  payments: (Omit<PanelRecovery, "path"> & { url: string })[];
  disputes: (Omit<PanelDispute, "path"> & { url: string })[];
  expiringCard: { brand: string | null; last4: string | null; month: number; year: number } | null;
}): CustomerLine[] {
  const day = (at: string) => formatDate(at, { style: "medium" });
  return [
    ...disputes.map((d) => ({
      title: `${formatMoney(d.amountCents, d.currency)} dispute: ${d.stateLabel}`,
      detail: [
        humanizeDisputeReason(d.reason),
        d.evidenceDeadline && d.state !== "submitted" && !isDisputeResolved(d.state)
          ? `respond by ${day(d.evidenceDeadline)}`
          : null,
      ]
        .filter(Boolean)
        .join(" · "),
      url: d.url,
    })),
    ...payments.map((p) => ({
      title: `${formatMoney(p.amountCents, p.currency)} failed payment: ${p.statusLabel}`,
      detail: `${p.kindLabel} · ${day(p.detectedAt)}`,
      url: p.url,
    })),
    ...(expiringCard
      ? [
          {
            title: "Card about to expire",
            detail: `${humanize(expiringCard.brand ?? "card")} ${expiringCard.last4 ?? ""} · ${String(expiringCard.month).padStart(2, "0")}/${expiringCard.year}`,
          },
        ]
      : []),
  ];
}
