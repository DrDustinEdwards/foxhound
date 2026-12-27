// Presentation helpers for the customer directory, apart from the query so they are unit-testable.

import { capitalize } from "@drdustinedwards/site-helpers/text";
import { formatDate } from "capsomer/behavior/time";
import { DAY_MS } from "~/lib/constants";

export function formatRelativeLastSeen(date: Date | null, now: Date): string {
  if (!date) return "-";
  const days = Math.floor((now.getTime() - date.getTime()) / DAY_MS);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return months === 1 ? "1mo ago" : `${months}mo ago`;
}

export function capitalizeTier(tier: string | null): string {
  return tier ? capitalize(tier) : "-";
}

/** The keys the live sync writes (buildDisputeSignals in signals.ts). */
interface DisputeSignalsShape {
  disputeCount?: number;
  wonCount?: number;
  lostCount?: number;
}

export function hasDisputeHistorySignal(disputeSignals: unknown): boolean {
  if (!disputeSignals || typeof disputeSignals !== "object") return false;
  const s = disputeSignals as DisputeSignalsShape;
  return (s.disputeCount ?? 0) > 0 || (s.wonCount ?? 0) > 0 || (s.lostCount ?? 0) > 0;
}

export type PlanPillTone = "info" | "nodata";

/** An unknown tier is capitalized, never shown raw. */
export function planTierPill(tier: string | null): { label: string; tone?: PlanPillTone } {
  // current_plan_tier is free text, so "Growth" and " pro " normalize.
  const key = tier?.trim().toLowerCase() ?? null;
  switch (key) {
    case "growth":
      return { label: "Growth", tone: "info" };
    case "scale":
      return { label: "Scale" };
    case "pro":
      return { label: "Pro" };
    default:
      return { label: capitalizeTier(key), tone: "nodata" };
  }
}

/** From scheduled_change_kind and _at. Null once the date passes, so a stale plan never reads as upcoming. */
export function scheduledChangeLabel(
  kind: string | null,
  at: Date | null,
  now: Date,
): string | null {
  if ((kind !== "cancel" && kind !== "change") || !at || at.getTime() <= now.getTime()) return null;
  return `Scheduled to ${kind} on ${formatDate(at, { style: "medium" }) ?? ""}`;
}
