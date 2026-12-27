import type { DeclineCategory } from "~/lib/constants";
import { DAY_MS } from "~/lib/constants";

// Deterministic 200-customer rosters for the two demo businesses, Teamflow and Bolt Analytics.

export type DemoTier = "starter" | "growth" | "scale" | "pro" | "hobby";
export type DemoLifecycleStatus = "active" | "at_risk" | "churned" | "paused";
export type DemoBillingCadence = "monthly" | "annual";
type DemoFpOutcome = "recovered" | "failed_unrecovered" | "active";

interface DemoScriptedFpEvent {
  detectedDaysAgo: number;
  declineCategory: DeclineCategory;
  outcome: DemoFpOutcome;
  daysToRecover?: number;
  // Excluded from headline dashboard aggregations (failedPayments.isRenewalNoise).
  isRenewalNoise?: boolean;
}

export interface TrajectoryPoint {
  daysAgo: number;
  healthScore: number;
  reason: string;
}

// Overrides the intelligence seed's computed engagement, for narratives the default formula would not produce.
export interface DemoEngagementOverride {
  emailOpened30d?: number;
  emailClicked30d?: number;
  lastEmailOpenedAtDaysAgo?: number | null; // null = no opens at all
}

interface DemoScripted {
  slug: string;
  failedPaymentEvents: DemoScriptedFpEvent[];
  healthTrajectory: TrajectoryPoint[];
  engagementOverride?: DemoEngagementOverride;
}

export interface DemoCustomer {
  stripeCustomerId: string;
  customerEmail: string;
  customerName: string;
  customerSince: Date;

  tier: DemoTier;
  planBaseCents: number;
  billingCadence: DemoBillingCadence;
  billingAnchorDay: number; // 1..28
  seats: number; // >=1
  perSeatCents: number; // 4900 Scale, 2500 Growth multi-seat, 0 elsewhere
  addonCents: number; // 0 | 2500 | 5000 (Growth only)

  status: DemoLifecycleStatus;
  churnedAt: Date | null; // populated iff status === 'churned'

  scripted: DemoScripted | null;

  // A forever percent-off coupon; MRR is after it.
  couponPercentOff?: number;
  // A planned Stripe schedule change or cancel_at, in days from the seed's now.
  scheduledChange?: { kind: "change" | "cancel"; daysFromNow: number };
}

export const TIER_BASE_CENTS: Record<DemoTier, number> = {
  starter: 2900,
  growth: 9900,
  scale: 29900,
  pro: 9900,
  hobby: 0,
};

export const SCALE_PER_SEAT_CENTS = 4900;
export const GROWTH_PER_SEAT_CENTS = 2500;
const ANNUAL_DISCOUNT = 0.9; // 10% off annual prepay

/** Before any annual discount; the base covers the first seat. */
export function monthlyTotalCents(c: DemoCustomer): number {
  if (c.tier === "hobby") return 0;
  return c.planBaseCents + Math.max(0, c.seats - 1) * c.perSeatCents + c.addonCents;
}

function couponFactor(c: DemoCustomer): number {
  return 1 - (c.couponPercentOff ?? 0) / 100;
}

/** Annual prepay is monthly * 12 * 0.9, then any coupon. Hobby is 0. */
export function invoiceAmountCents(c: DemoCustomer): number {
  const monthly = monthlyTotalCents(c) * couponFactor(c);
  if (c.billingCadence === "annual") {
    return Math.round(monthly * 12 * ANNUAL_DISCOUNT);
  }
  return Math.round(monthly);
}

/** Contribution to MRR after coupons; annual is normalized to a month. Churned and Hobby are 0. */
export function monthlyMrrCents(c: DemoCustomer): number {
  if (c.status === "churned") return 0;
  const monthly = monthlyTotalCents(c) * couponFactor(c);
  if (c.billingCadence === "annual") {
    return Math.round((monthly * 12 * ANNUAL_DISCOUNT) / 12);
  }
  return Math.round(monthly);
}

/** Scripted customers get hand-placed failures only. */
export function isDayWalkEligible(c: DemoCustomer): boolean {
  return c.scripted === null && c.tier !== "hobby";
}

const TIER_LABEL: Record<DemoTier, string> = {
  starter: "Starter",
  growth: "Growth",
  scale: "Scale",
  pro: "Pro",
  hobby: "Hobby",
};

/** The failed_payments.plan_name label: tier plus seats, add-on and annual. */
export function planNameFor(c: DemoCustomer): string {
  const parts: string[] = [];
  if (c.seats > 1) parts.push(`${c.seats} seats`);
  if (c.addonCents > 0) parts.push("add-on");
  if (c.billingCadence === "annual") parts.push("annual");
  return parts.length ? `${TIER_LABEL[c.tier]}, ${parts.join(", ")}` : TIER_LABEL[c.tier];
}

// FNV-1a, shared by the demo seeds so they hash off one scheme.

export function seededInt(seed: string, max: number): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % max;
}

export function seededFloat(seed: string): number {
  return seededInt(seed, 1_000_000) / 1_000_000;
}

export function pick<T>(seed: string, choices: readonly T[]): T {
  return choices[seededInt(seed, choices.length)];
}

export function daysAgo(now: Date, n: number): Date {
  return new Date(now.getTime() - n * DAY_MS);
}
