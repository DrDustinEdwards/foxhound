// Real-time subscription changes, so the merchant hears the same day. The webhook reads them off
// previous_attributes with no Stripe call into their own log (subscription_changes); the daily sync stays the
// source of truth for MRR and plan, and these never write its columns.

import { DAY_MS } from "~/lib/constants";

import { billingInterval, monthlyEquivalentCents } from "./signals";
import { stripeDate } from "~/lib/stripe/time";

type SubscriptionChangeKind =
  | "cancel_scheduled"
  | "cancel_reversed"
  | "paused"
  | "resumed"
  | "downgraded";

export interface SubscriptionChange {
  kind: SubscriptionChangeKind;
  cancelAt: Date | null;
  resumesAt: Date | null;
  previousMrrCents: number | null;
  currentMrrCents: number | null;
}

interface ItemLike {
  quantity?: number | null;
  current_period_end?: number | null;
  price?: {
    unit_amount?: number | null;
    recurring?: { interval?: string | null; interval_count?: number | null } | null;
  } | null;
}

export interface SubscriptionLike {
  cancel_at_period_end?: boolean | null;
  cancel_at?: number | null;
  pause_collection?: { resumes_at?: number | null } | null;
  items?: { data?: ItemLike[] | null } | null;
}

/** Monthly equivalent at list price (signals.ts). Unlike the daily sync's MRR it applies no discounts. */
function itemsMrrCents(items: ItemLike[]): number {
  return items.reduce(
    (sum, item) =>
      sum +
      monthlyEquivalentCents(
        item.price?.unit_amount ?? 0,
        item.quantity ?? 1,
        billingInterval(item.price?.recurring?.interval),
        item.price?.recurring?.interval_count ?? 1,
      ),
    0,
  );
}

function scheduled(
  cancelAtPeriodEnd: boolean | null | undefined,
  cancelAt: number | null | undefined,
): boolean {
  return cancelAtPeriodEnd === true || (cancelAt ?? null) !== null;
}

/** cancel_at, else the latest item period end (on the pinned API version the period lives on the item). */
function cancelDate(sub: SubscriptionLike): Date | null {
  if (sub.cancel_at) return stripeDate(sub.cancel_at);
  const ends = (sub.items?.data ?? []).map((i) => i.current_period_end ?? 0).filter((n) => n > 0);
  return ends.length > 0 ? stripeDate(Math.max(...ends)) : null;
}

/** Only fields in previous_attributes count, so an unrelated update records nothing. */
export function detectSubscriptionChanges(
  sub: SubscriptionLike,
  previous: Record<string, unknown> | null | undefined,
): SubscriptionChange[] {
  const prev = (previous ?? {}) as SubscriptionLike & Record<string, unknown>;
  const changes: SubscriptionChange[] = [];
  const blank = { cancelAt: null, resumesAt: null, previousMrrCents: null, currentMrrCents: null };

  if ("cancel_at_period_end" in prev || "cancel_at" in prev) {
    const now = scheduled(sub.cancel_at_period_end, sub.cancel_at);
    const was = scheduled(
      "cancel_at_period_end" in prev ? prev.cancel_at_period_end : sub.cancel_at_period_end,
      "cancel_at" in prev ? prev.cancel_at : sub.cancel_at,
    );
    // A moved date is recorded again so the latest row carries it.
    if (now) changes.push({ ...blank, kind: "cancel_scheduled", cancelAt: cancelDate(sub) });
    else if (was) changes.push({ ...blank, kind: "cancel_reversed" });
  }

  if ("pause_collection" in prev) {
    const now = (sub.pause_collection ?? null) !== null;
    const was = (prev.pause_collection ?? null) !== null;
    if (now)
      changes.push({
        ...blank,
        kind: "paused",
        resumesAt: stripeDate(sub.pause_collection?.resumes_at),
      });
    else if (was) changes.push({ ...blank, kind: "resumed" });
  }

  const prevItems = prev.items?.data;
  if (Array.isArray(prevItems)) {
    const previousMrrCents = itemsMrrCents(prevItems);
    const currentMrrCents = itemsMrrCents(sub.items?.data ?? []);
    if (currentMrrCents < previousMrrCents) {
      changes.push({ ...blank, kind: "downgraded", previousMrrCents, currentMrrCents });
    }
  }
  return changes;
}

export interface SubscriptionChangeRow {
  stripeSubscriptionId: string;
  kind: string;
  cancelAt: Date | null;
  resumesAt: Date | null;
  occurredAt: Date;
}

export interface SubscriptionChangeState {
  /** The earliest pending date (null when the event carried none). */
  cancellationPending: { at: Date | null } | undefined;
  pausePending: { resumesAt: Date | null } | undefined;
  recentDowngradeAt: Date | null;
}

/** One quarter; after that the daily sync's plan change count carries it. */
const DOWNGRADE_WINDOW_DAYS = 90;

/** Per subscription the latest cancel row and latest pause row win, so a reversal clears a scheduling; a passed
 *  date is no longer pending. */
export function summarizeSubscriptionChanges(
  rows: SubscriptionChangeRow[],
  nowMs: number,
): SubscriptionChangeState | null {
  const latest = new Map<string, SubscriptionChangeRow>();
  let recentDowngradeAt: Date | null = null;
  for (const row of rows) {
    if (row.kind === "downgraded") {
      if (nowMs - row.occurredAt.getTime() <= DOWNGRADE_WINDOW_DAYS * DAY_MS) {
        if (!recentDowngradeAt || row.occurredAt > recentDowngradeAt)
          recentDowngradeAt = row.occurredAt;
      }
      continue;
    }
    const family =
      row.kind === "cancel_scheduled" || row.kind === "cancel_reversed" ? "cancel" : "pause";
    const key = `${row.stripeSubscriptionId}:${family}`;
    const seen = latest.get(key);
    if (!seen || row.occurredAt >= seen.occurredAt) latest.set(key, row);
  }

  let cancellationPending: SubscriptionChangeState["cancellationPending"];
  let pausePending: SubscriptionChangeState["pausePending"];
  for (const row of latest.values()) {
    if (row.kind === "cancel_scheduled" && (!row.cancelAt || row.cancelAt.getTime() > nowMs)) {
      const at = row.cancelAt;
      if (
        !cancellationPending ||
        (at && (!cancellationPending.at || at < cancellationPending.at))
      ) {
        cancellationPending = { at };
      }
    }
    if (row.kind === "paused" && (!row.resumesAt || row.resumesAt.getTime() > nowMs)) {
      pausePending = { resumesAt: row.resumesAt };
    }
  }

  if (!cancellationPending && !pausePending && !recentDowngradeAt) return null;
  return { cancellationPending, pausePending, recentDowngradeAt };
}
