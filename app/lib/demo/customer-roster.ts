import {
  type DemoBillingCadence,
  type DemoCustomer,
  type DemoLifecycleStatus,
  type DemoTier,
  GROWTH_PER_SEAT_CENTS,
  SCALE_PER_SEAT_CENTS,
  TIER_BASE_CENTS,
  daysAgo,
  seededInt,
} from "./customer-base";
import {
  BOLT_COMPANY_PREFIXES,
  BOLT_COMPANY_SUFFIXES,
  TEAMFLOW_COMPANY_PREFIXES,
  TEAMFLOW_COMPANY_SUFFIXES,
  emailFromName,
  generateNameNoCollision,
} from "./customer-names";
import { teamflowScripted } from "./customer-teamflow";
import { boltScripted } from "./customer-bolt";

/** Growth-curve weighted. */
function sampleCustomerSince(seed: string, now: Date): Date {
  const bucket = seededInt(`${seed}:agebucket`, 100);
  let days: number;
  if (bucket < 40) {
    days = seededInt(`${seed}:agedays`, 180);
  } else if (bucket < 75) {
    days = 180 + seededInt(`${seed}:agedays`, 180);
  } else {
    days = 360 + seededInt(`${seed}:agedays`, 180);
  }
  return daysAgo(now, days);
}

function sampleBillingCadence(seed: string): DemoBillingCadence {
  return seededInt(`${seed}:cadence`, 100) < 80 ? "monthly" : "annual";
}

/** Weighted toward days 1 and 15. */
function sampleBillingAnchorDay(seed: string): number {
  const bias = seededInt(`${seed}:anchorbias`, 100);
  if (bias < 30) return 1;
  if (bias < 55) return 15;
  return 1 + seededInt(`${seed}:anchor`, 28);
}

function sampleLifecycleStatus(seed: string): DemoLifecycleStatus {
  const r = seededInt(`${seed}:status`, 100);
  if (r < 70) return "active";
  if (r < 85) return "at_risk";
  if (r < 95) return "churned";
  return "paused";
}

/** Weighted toward the last 14 days, the active win-back candidates. */
function sampleChurnedAt(seed: string, now: Date): Date {
  const bucket = seededInt(`${seed}:churnedbucket`, 100);
  let days: number;
  if (bucket < 40) days = 1 + seededInt(`${seed}:d`, 13); // 1..13
  else if (bucket < 75) days = 14 + seededInt(`${seed}:d`, 47); // 14..60
  else days = 60 + seededInt(`${seed}:d`, 121); // 60..180
  return daysAgo(now, days);
}

function sampleSeats(seed: string, tier: DemoTier): number {
  if (tier === "starter" || tier === "hobby") return 1;
  if (tier === "growth" || tier === "pro") {
    const r = seededInt(`${seed}:seats`, 100);
    if (r < 70) return 1;
    if (r < 90) return 2;
    return 3;
  }
  // Scale.
  const r = seededInt(`${seed}:seats`, 100);
  if (r < 30) return 1;
  if (r < 80) return 2 + seededInt(`${seed}:seatsmid`, 4);
  if (r < 95) return 6 + seededInt(`${seed}:seatshigh`, 5);
  return 11 + seededInt(`${seed}:seatsxhi`, 10);
}

function perSeatCentsForTier(tier: DemoTier, seats: number): number {
  if (tier === "scale") return SCALE_PER_SEAT_CENTS;
  if ((tier === "growth" || tier === "pro") && seats > 1) return GROWTH_PER_SEAT_CENTS;
  return 0;
}

function sampleCoupon(seed: string, tier: DemoTier): number | null {
  if (tier === "hobby") return null;
  return seededInt(`${seed}:coupon`, 100) < 10 ? 20 : null;
}

function sampleAddon(seed: string, tier: DemoTier): number {
  if (tier !== "growth") return 0;
  const r = seededInt(`${seed}:addon`, 100);
  if (r < 15) return 2500;
  if (r < 30) return 5000;
  return 0;
}

function buildAnonymousCustomer(
  seedPrefix: string,
  customerId: string,
  tier: DemoTier,
  companyBiasPct: number,
  prefixes: readonly string[],
  suffixes: readonly string[],
  now: Date,
  reservedNames: Set<string>,
): DemoCustomer {
  const seed = `${seedPrefix}:${customerId}`;
  const customerName = generateNameNoCollision(
    seed,
    companyBiasPct,
    prefixes,
    suffixes,
    reservedNames,
  );
  const customerEmail = emailFromName(customerName, customerId);
  const customerSince = sampleCustomerSince(seed, now);
  const billingCadence = sampleBillingCadence(seed);
  const billingAnchorDay = sampleBillingAnchorDay(seed);
  const seats = sampleSeats(seed, tier);
  const perSeatCents = perSeatCentsForTier(tier, seats);
  const addonCents = sampleAddon(seed, tier);
  const status = sampleLifecycleStatus(seed);
  const churnedAt = status === "churned" ? sampleChurnedAt(seed, now) : null;
  const couponPercentOff = sampleCoupon(seed, tier);

  return {
    stripeCustomerId: customerId,
    customerEmail,
    customerName,
    customerSince,
    tier,
    planBaseCents: TIER_BASE_CENTS[tier],
    billingCadence,
    billingAnchorDay,
    seats,
    perSeatCents,
    addonCents,
    status,
    churnedAt,
    scripted: null,
    ...(couponPercentOff ? { couponPercentOff } : {}),
  };
}

interface RosterSpec {
  seedPrefix: string;
  idSlug: string;
  /** Built in this key order. */
  anonPerTier: Partial<Record<DemoTier, number>>;
  companyBiasPct: number;
  prefixes: readonly string[];
  suffixes: readonly string[];
}

function buildBase(spec: RosterSpec, scripted: DemoCustomer[], now: Date): DemoCustomer[] {
  const reservedNames = new Set(scripted.map((c) => c.customerName));
  const anonymous: DemoCustomer[] = [];
  let seq = 1;
  for (const [tier, count] of Object.entries(spec.anonPerTier) as [DemoTier, number][]) {
    for (let i = 0; i < count; i++) {
      const customerId = `cus_${spec.idSlug}_${String(seq).padStart(3, "0")}`;
      seq++;
      anonymous.push(
        buildAnonymousCustomer(
          spec.seedPrefix,
          customerId,
          tier,
          spec.companyBiasPct,
          spec.prefixes,
          spec.suffixes,
          now,
          reservedNames,
        ),
      );
    }
  }
  return [...scripted, ...anonymous];
}

// 200 customers: the anonymous slots below plus 7 scripted.
const TEAMFLOW_ROSTER: RosterSpec = {
  seedPrefix: "teamflow:v2",
  idSlug: "teamflow",
  anonPerTier: { starter: 99, growth: 57, scale: 37 },
  companyBiasPct: 50,
  prefixes: TEAMFLOW_COMPANY_PREFIXES,
  suffixes: TEAMFLOW_COMPANY_SUFFIXES,
};

export function buildTeamflowBase(now: Date = new Date()): DemoCustomer[] {
  return buildBase(TEAMFLOW_ROSTER, teamflowScripted(now), now);
}

// 200 customers, 4 scripted. Dev tools, so names lean toward companies.
const BOLT_ROSTER: RosterSpec = {
  seedPrefix: "bolt:v2",
  idSlug: "bolt",
  anonPerTier: { pro: 117, hobby: 79 },
  companyBiasPct: 60,
  prefixes: BOLT_COMPANY_PREFIXES,
  suffixes: BOLT_COMPANY_SUFFIXES,
};

export function buildBoltBase(now: Date = new Date()): DemoCustomer[] {
  return buildBase(BOLT_ROSTER, boltScripted(now), now);
}
