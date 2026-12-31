import { humanize } from "@drdustinedwards/site-helpers/text";
import { formatMoney } from "@dustinedwards/site-runtime/money";
import { formatDate } from "capsomer/behavior/time";
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";

import { expiringCardAlerts, type Db } from "~/db";
import {
  FAILED_PAYMENT_STATUS_ACTIVE,
  PANEL_ROWS,
  RETENTION_DISPUTE_FILES_DAYS,
} from "~/lib/constants";
import { humanizeDisputeReason, isDisputeResolved } from "~/lib/disputes/labels";
import { emailCounts, emailPanel } from "~/lib/stripe-app/objects.server";
import type { PanelDispute, PanelRecovery } from "~/lib/stripe-app/panel-types";

import { paymentProgress, type PaymentProgress } from "./payment-progress.server";

/** For an address with nothing to show: a closed dispute loses its email address (evidence-retention.server.ts). */
export const OLD_DISPUTES_LINE = `Disputes closed more than ${RETENTION_DISPUTE_FILES_DAYS} days ago are not found by email.`;

/** What a helpdesk or Zapier shows about one customer, by email: their failed payments and disputes, newest first, and
 *  a card about to expire. `path`s become whole addresses. Rows with no address are stored blank, so a blank or
 *  partial one finds nobody. */
export async function customerByEmail(
  db: Db,
  accountId: string,
  origin: string,
  email: string,
  now = new Date(),
) {
  const address = email.trim().toLowerCase();
  if (!address.includes("@"))
    return {
      payments: [],
      disputes: [],
      expiringCard: null,
      mayHaveOlder: false,
      lines: [],
      counts: { recoveringPayments: 0, openDisputes: 0 },
    };
  const [{ recoveries, disputes }, counts, [card]] = await Promise.all([
    emailPanel(db, accountId, address),
    emailCounts(db, accountId, address),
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
          eq(sql`lower(${expiringCardAlerts.customerEmail})`, address),
          // The alert stays after its card expires.
          gte(
            sql`${expiringCardAlerts.expiresYear} * 12 + ${expiringCardAlerts.expiresMonth}`,
            now.getUTCFullYear() * 12 + now.getUTCMonth() + 1,
          ),
        ),
      )
      .orderBy(desc(expiringCardAlerts.createdAt))
      .limit(1),
  ]);
  const found = {
    payments: recoveries.map(({ path, ...payment }) => ({ ...payment, url: `${origin}${path}` })),
    disputes: disputes.map(({ path, ...dispute }) => ({ ...dispute, url: `${origin}${path}` })),
    expiringCard: card ?? null,
    /** Of all of them, not only the newest listed. */
    counts,
    mayHaveOlder: recoveries.length === PANEL_ROWS || disputes.length === PANEL_ROWS,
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

/** The same as lines a chat or an inbox can show as they are: what still needs someone first, then what is over. */
function linesOf({
  payments,
  disputes,
  expiringCard,
  mayHaveOlder,
}: {
  payments: (Omit<PanelRecovery, "path"> & { url: string })[];
  disputes: (Omit<PanelDispute, "path"> & { url: string })[];
  expiringCard: { brand: string | null; last4: string | null; month: number; year: number } | null;
  mayHaveOlder: boolean;
}): CustomerLine[] {
  const day = (at: string) => formatDate(at, { style: "medium" });
  const dueOf = (d: (typeof disputes)[number]) =>
    d.state === "submitted" || isDisputeResolved(d.state) ? null : d.evidenceDeadline;
  const recovering = (p: (typeof payments)[number]) => p.status === FAILED_PAYMENT_STATUS_ACTIVE;
  const dispute = (d: (typeof disputes)[number]) => {
    const due = dueOf(d);
    const reason = humanizeDisputeReason(d.reason);
    return {
      title: `${formatMoney(d.amountCents, d.currency)} dispute: ${due ? `Respond by ${day(due)}` : d.stateLabel}`,
      detail: due ? `${reason} · ${d.stateLabel}` : reason,
      url: d.url,
    };
  };
  const payment = (p: (typeof payments)[number]) => ({
    title: `${formatMoney(p.amountCents, p.currency)} failed payment: ${recovering(p) ? "Being recovered" : p.statusLabel}`,
    detail: `${p.kindLabel} · ${day(p.detectedAt)}`,
    url: p.url,
  });
  const card = expiringCard && {
    title: `Card expires ${formatDate(Date.UTC(expiringCard.year, expiringCard.month - 1, 15), { style: "monthYear" })}`,
    detail: [humanize(expiringCard.brand ?? "card"), expiringCard.last4].filter(Boolean).join(" "),
  };
  return [
    ...disputes.filter(dueOf).map(dispute),
    ...payments.filter(recovering).map(payment),
    ...(card ? [card] : []),
    ...disputes.filter((d) => !dueOf(d)).map(dispute),
    ...payments.filter((p) => !recovering(p)).map(payment),
    ...(mayHaveOlder
      ? [{ title: "There may be older ones", detail: `Only the ${PANEL_ROWS} newest are listed` }]
      : []),
  ];
}
