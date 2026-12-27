import {
  BILLABLE_ATTRIBUTION_KINDS,
  EMAIL_ENGAGEMENT_WINDOW_MS,
  type AttributionKind,
} from "~/lib/constants";
import { isRetryStep } from "~/lib/recovery/schedule";

// PRICING.md: a recovery is BILLABLE only when a Foxhound action provably preceded payment.

export interface AttributionSignals {
  succeededRetryStepId?: string | null;
  cardUpdateRef?: string | null;
  /** Click, not open: opens are inflated by Apple MPP and never bill (PRICING.md). */
  clickedEngagementId?: string | null;
}

export interface ResolvedAttribution {
  kind: AttributionKind;
  ref: string | null;
}

/**
 * Priority order: a succeeded retry is the strongest proof of causation, so it beats a coincident click.
 * stripe_baseline is free.
 */
export function resolveAttribution(signals: AttributionSignals): ResolvedAttribution {
  if (signals.succeededRetryStepId) {
    return { kind: "foxhound_retry", ref: signals.succeededRetryStepId };
  }
  if (signals.cardUpdateRef) {
    return { kind: "card_update", ref: signals.cardUpdateRef };
  }
  if (signals.clickedEngagementId) {
    return { kind: "email_engaged", ref: signals.clickedEngagementId };
  }
  return { kind: "stripe_baseline", ref: null };
}

export function isBillableAttribution(kind: AttributionKind): boolean {
  return (BILLABLE_ATTRIBUTION_KINDS as readonly string[]).includes(kind);
}

export interface AttributionStepRow {
  id: string;
  stepType: string;
  result: string | null;
  clickedAt: Date | null;
  /** A card update counts only before the payment; absent reads as "not known to be later". */
  executedAt?: Date | null;
  /** A click that failed a scanner test is shown and never bills. */
  clickSuspectReason?: string | null;
}

/** Through `new Date`, so a driver returning an ISO string cannot make the comparator throw on the money path. */
function clickedAtMs(step: AttributionStepRow): number {
  return new Date(step.clickedAt as Date).getTime();
}

/** Pure, so it is testable without a database. */
export function findAttributionSignals(
  steps: AttributionStepRow[],
  /** When the money arrived. Required, so the compiler lists every call site. */
  recoveredAt: Date,
): AttributionSignals {
  const succeededRetry = steps.find(
    (s) => isRetryStep(s.stepType) && s.result === "retry_succeeded",
  );
  const recoveredAtMs = recoveredAt.getTime();
  // A card update after the payment cannot have caused it, and a late webhook must not bill the merchant for it.
  const cardUpdate = steps.find(
    (s) =>
      s.stepType === "card_update" &&
      s.result === "card_updated" &&
      (s.executedAt == null || new Date(s.executedAt).getTime() <= recoveredAtMs),
  );
  // The latest click wins. It must precede the recovery and be recent enough to have caused it.
  const clicked = steps
    .filter((s) => s.clickedAt != null)
    // A SUSPECT CLICK NEVER BILLS. It stays on the ledger, as the merchant's evidence.
    .filter((s) => !s.clickSuspectReason)
    .filter((s) => {
      const ms = clickedAtMs(s);
      return ms < recoveredAtMs && recoveredAtMs - ms <= EMAIL_ENGAGEMENT_WINDOW_MS;
    })
    .sort((a, b) => clickedAtMs(b) - clickedAtMs(a))[0];
  return {
    succeededRetryStepId: succeededRetry?.id ?? null,
    cardUpdateRef: cardUpdate?.id ?? null,
    clickedEngagementId: clicked?.id ?? null,
  };
}
