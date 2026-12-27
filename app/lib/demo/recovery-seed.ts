import type {
  expiringCardAlerts,
  failedPayments,
  recoveredPayments,
  recoverySteps,
  winBackSequences,
  winBackSteps,
} from "~/db";
import { DAY_MS, DECLINE_CATEGORIES, type DeclineCategory } from "~/lib/constants";
import { classifyDecline } from "~/lib/recovery/decline";
import { TEAMFLOW_DEMO, type DemoBusiness } from "./constants";
import { isDayWalkEligible, daysAgo, type DemoCustomer } from "./customer-base";
import {
  type ResolvedOutcome,
  classifyDayIntensity,
  failuresForDay,
  pickCustomerForDay,
  randomBusinessHour,
  sampleDeclineCode,
  sampleDeclineCodeForCategory,
} from "./recovery-sampling";
import { buildFailure } from "./recovery-failure";
import { buildExpiringCardAlerts, buildWinback } from "./recovery-winback";

// Pure: plain insert rows, no I/O.

// A year of failures, so what the demo shows for all time is larger than what it shows for this month.
const WALK_DAYS = 365;

/** `walkSalt` keeps the two businesses from failing on the same days; Teamflow's is empty so its data is stable. */
export interface SeedBusiness {
  accountId: string;
  merchantName: string;
  idPrefix: string;
  walkSalt: string;
}

function seedBusinessFor(business: DemoBusiness): SeedBusiness {
  return {
    accountId: business.accountId,
    merchantName: business.name,
    idPrefix: business.idPrefix,
    walkSalt: business.idPrefix === TEAMFLOW_DEMO.idPrefix ? "" : business.idPrefix,
  };
}

export type FailedPaymentInsert = typeof failedPayments.$inferInsert;
export type RecoveryStepInsert = typeof recoverySteps.$inferInsert;
export type RecoveredPaymentInsert = typeof recoveredPayments.$inferInsert;
export type ExpiringCardAlertInsert = typeof expiringCardAlerts.$inferInsert;
export type WinBackSequenceInsert = typeof winBackSequences.$inferInsert;
export type WinBackStepInsert = typeof winBackSteps.$inferInsert;

export interface RecoverySeedResult {
  failedPayments: FailedPaymentInsert[];
  recoverySteps: RecoveryStepInsert[];
  recoveredPayments: RecoveredPaymentInsert[];
  expiringCardAlerts: ExpiringCardAlertInsert[];
  winBackSequences: WinBackSequenceInsert[];
  winBackSteps: WinBackStepInsert[];
}

export function buildRecoverySeed(
  accountId: string,
  customers: DemoCustomer[],
  now: Date,
  business: DemoBusiness = TEAMFLOW_DEMO,
): RecoverySeedResult {
  const biz = { ...seedBusinessFor(business), accountId };
  const failedPayments: FailedPaymentInsert[] = [];
  const recoverySteps: RecoveryStepInsert[] = [];
  const recoveredPayments: RecoveredPaymentInsert[] = [];
  let idSeq = 0;

  // Scripted failures, placed exactly per their event list.
  for (const c of customers) {
    if (!c.scripted) continue;
    for (const ev of c.scripted.failedPaymentEvents) {
      idSeq++;
      const detectedAt = daysAgo(now, ev.detectedDaysAgo);
      const seed = `${c.stripeCustomerId}:${ev.detectedDaysAgo}`;
      const declineCode = sampleDeclineCodeForCategory(seed, ev.declineCategory);
      const forcedOutcome: ResolvedOutcome =
        ev.outcome === "active"
          ? { kind: "active" }
          : ev.outcome === "failed_unrecovered"
            ? { kind: "failed_unrecovered" }
            : {
                kind: "recovered",
                recoveredAt: new Date(detectedAt.getTime() + (ev.daysToRecover ?? 0) * DAY_MS),
                causeMode:
                  ev.declineCategory === "soft" || ev.declineCategory === "network"
                    ? "retry"
                    : "click",
              };
      const built = buildFailure(
        biz,
        c,
        ev.declineCategory,
        declineCode,
        detectedAt,
        now,
        idSeq,
        ev.isRenewalNoise ?? false,
        forcedOutcome,
      );
      failedPayments.push(built.failedPayment);
      recoverySteps.push(...built.steps);
      if (built.recovered) recoveredPayments.push(built.recovered);
    }
  }

  const eligible = customers.filter(isDayWalkEligible);
  const recentByCustomer = new Map<string, Date[]>();
  const placeWalkFailure = (
    customer: DemoCustomer,
    category: DeclineCategory,
    declineCode: string,
    detectedAt: Date,
  ) => {
    idSeq++;
    const built = buildFailure(biz, customer, category, declineCode, detectedAt, now, idSeq, false);
    failedPayments.push(built.failedPayment);
    recoverySteps.push(...built.steps);
    if (built.recovered) recoveredPayments.push(built.recovered);
    const arr = recentByCustomer.get(customer.stripeCustomerId) ?? [];
    arr.push(detectedAt);
    recentByCustomer.set(customer.stripeCustomerId, arr);
  };
  for (let dayAgoVal = WALK_DAYS; dayAgoVal >= 0; dayAgoVal--) {
    const day = daysAgo(now, dayAgoVal);
    const intensity = classifyDayIntensity(day);
    const dailySeed = `${biz.walkSalt}walk:day:${dayAgoVal}`;
    const numFailures = failuresForDay(intensity, dailySeed);
    for (let j = 0; j < numFailures; j++) {
      const pickSeed = `${dailySeed}:${j}`;
      const customer = pickCustomerForDay(eligible, day, pickSeed, recentByCustomer);
      if (!customer) continue;
      const declineCode = sampleDeclineCode(pickSeed);
      const category = classifyDecline(declineCode);
      const detectedAt = randomBusinessHour(day, pickSeed);
      placeWalkFailure(customer, category, declineCode, detectedAt);
    }
  }

  // A rare category (revoked and unknown are 4% each) can roll zero rows on many dates.
  const placedCategories = new Set(failedPayments.map((f) => f.declineCategory));
  let topUpIndex = 0;
  for (const category of DECLINE_CATEGORIES) {
    if (placedCategories.has(category)) continue;
    // Distinct days, old enough that the sequence has actually run.
    const dayAgoVal = Math.min(WALK_DAYS, 10 + topUpIndex * 3);
    topUpIndex++;
    const day = daysAgo(now, dayAgoVal);
    const pickSeed = `${biz.walkSalt}walk:topup:${category}`;
    const customer = pickCustomerForDay(eligible, day, pickSeed, recentByCustomer) ?? eligible[0];
    if (!customer) continue;
    const declineCode = sampleDeclineCodeForCategory(pickSeed, category);
    const detectedAt = randomBusinessHour(day, pickSeed);
    placeWalkFailure(customer, category, declineCode, detectedAt);
  }

  const { sequences: winBackSequenceRows, steps: winBackStepRows } = buildWinback(
    biz,
    customers,
    now,
  );
  const expiringCardAlertRows = buildExpiringCardAlerts(biz, customers, now);

  return {
    failedPayments,
    recoverySteps,
    recoveredPayments,
    expiringCardAlerts: expiringCardAlertRows,
    winBackSequences: winBackSequenceRows,
    winBackSteps: winBackStepRows,
  };
}
