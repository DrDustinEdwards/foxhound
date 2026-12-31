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
  /** When that click was made. */
  clickedEngagementAt?: Date | null;
}

export interface ResolvedAttribution {
  kind: AttributionKind;
  ref: string | null;
  /** email_engaged only: the click it rests on, which must still be clean when the recovery is written. */
  clickedAt?: Date | null;
}

/** recovered_payments.recovery_method. */
export function recoveryMethodOf(kind: AttributionKind): string {
  return kind === "email_engaged" ? "email" : kind;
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
    return {
      kind: "email_engaged",
      ref: signals.clickedEngagementId,
      clickedAt: signals.clickedEngagementAt,
    };
  }
  return { kind: "stripe_baseline", ref: null };
}

export function isBillableAttribution(kind: AttributionKind): boolean {
  return (BILLABLE_ATTRIBUTION_KINDS as readonly string[]).includes(kind);
}

interface StepClicks {
  /** The first click. */
  clickedAt: Date | null;
  /** Why the first click failed a scanner test. */
  clickSuspectReason?: string | null;
  lastCleanClickAt?: Date | null;
}

export interface AttributionStepRow extends StepClicks {
  id: string;
  stepType: string;
  result: string | null;
  /** A card update counts only before the payment; absent reads as "not known to be later". */
  executedAt?: Date | null;
}

/** The step's clicks that may bill, newest first: the latest clean one, and the first when nothing marked it.
 *  Through `new Date`, so a driver returning an ISO string cannot make the comparator throw on the money path. */
function cleanClicks(step: StepClicks): Date[] {
  return [step.lastCleanClickAt, step.clickSuspectReason ? null : step.clickedAt]
    .filter((at) => at != null)
    .map((at) => new Date(at));
}

/** The click to show as the customer's, or null. A SUSPECT CLICK IS NEVER ONE, here or in attribution. */
export function latestCleanClick(step: StepClicks): Date | null {
  return cleanClicks(step)[0] ?? null;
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
    .flatMap((s) => cleanClicks(s).map((at) => ({ id: s.id, at })))
    .filter(({ at }) => {
      const ms = at.getTime();
      return ms < recoveredAtMs && recoveredAtMs - ms <= EMAIL_ENGAGEMENT_WINDOW_MS;
    })
    .sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  return {
    succeededRetryStepId: succeededRetry?.id ?? null,
    cardUpdateRef: cardUpdate?.id ?? null,
    clickedEngagementId: clicked?.id ?? null,
    clickedEngagementAt: clicked?.at ?? null,
  };
}
