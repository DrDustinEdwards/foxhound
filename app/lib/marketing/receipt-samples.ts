import {
  DISPUTE_FEE_BPS,
  RECOVERY_FEE_BPS,
  RECOVERY_MATURITY_DAYS,
  type DeclineCategory,
} from "~/lib/constants";
import { isRetryStep, RECOVERY_SCHEDULES } from "~/lib/recovery/schedule";

// The home page's sample receipts: one invented payment per decline type, walked down that type's real schedule (RECOVERY_SCHEDULES) to the step that recovers it, then split by the real fee. The amounts and the step each one recovers on are examples; the steps, their hours, the fee and the hold are the engine's.

export interface ReceiptStep {
  when: string;
  what: string;
  outcome: string;
  good?: boolean;
}

export interface ReceiptSample {
  category: DeclineCategory;
  /** A Stripe decline code of this type. */
  code: string;
  /** The payment that failed, in cents. */
  amountCents: number;
  /** The schedule steps this payment went through, in order: each step's hour and whether it was a card retry. */
  run: { hours: number; retry: boolean }[];
  /** What was recovered, in cents: the payment's amount, or zero when nothing was. */
  recoveredCents: number;
  /** The schedule hour the payment was recovered at, or null when it was not. */
  wonAtHours: number | null;
  steps: ReceiptStep[];
  recovered: string;
  fee: string;
  keep: string;
  note: string;
}

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const when = (hours: number) => (hours < 24 ? `${hours}h` : `Day ${Math.round(hours / 24)}`);

/** Each type's example: its code, the failed payment's amount, and which step of its schedule recovers it (none for revoked). */
const EXAMPLES: Record<
  DeclineCategory,
  { code: string; cents: number; wonStep: number | null; won?: string; note: string }
> = {
  soft: {
    code: "insufficient_funds",
    cents: 14900,
    wonStep: 2,
    note: "Recovered by Foxhound's sequence",
  },
  network: {
    code: "issuer_not_available",
    cents: 8900,
    wonStep: 1,
    note: "Recovered by Foxhound's sequence",
  },
  expired: {
    code: "expired_card",
    cents: 9900,
    wonStep: 1,
    won: "Card updated, paid",
    note: "Recovered by Foxhound's sequence",
  },
  fraud: {
    code: "stolen_card",
    cents: 4900,
    wonStep: 1,
    won: "New card added, paid",
    note: "Never retried on the old card",
  },
  revoked: {
    code: "revocation_of_authorization",
    cents: 5900,
    wonStep: null,
    note: "One email, no retries. Nothing recovered, nothing billed.",
  },
  unknown: {
    code: "code not recognized",
    cents: 2900,
    wonStep: 1,
    won: "Card updated, paid",
    note: "Never retried on a code Foxhound cannot classify",
  },
};

export const RECEIPT_SAMPLES: ReceiptSample[] = (
  Object.keys(RECOVERY_SCHEDULES) as DeclineCategory[]
).map((category) => {
  const { code, cents, wonStep, won, note } = EXAMPLES[category];
  const schedule = RECOVERY_SCHEDULES[category];
  const run = schedule.slice(0, wonStep === null ? schedule.length : wonStep + 1);
  const wonAtHours = wonStep === null ? null : (schedule[wonStep]?.offsetHours ?? null);
  const steps: ReceiptStep[] = run.map((step, i) => {
    const retry = isRetryStep(step.stepType);
    const last = wonStep !== null && i === wonStep;
    return {
      when: when(step.offsetHours),
      what: retry ? "Card retry" : "Email sent",
      outcome: last ? `${won ?? "Paid"} ${usd(cents)}` : retry ? "Declined" : "Opened",
      good: last,
    };
  });
  if (wonAtHours !== null) {
    steps.push({
      when: when(wonAtHours + RECOVERY_MATURITY_DAYS * 24),
      what: `Held ${RECOVERY_MATURITY_DAYS} days`,
      outcome: "Fee billed",
    });
  }
  const recoveredCents = wonAtHours === null ? 0 : cents;
  const fee = Math.round((recoveredCents * RECOVERY_FEE_BPS) / 10_000);
  return {
    category,
    code,
    amountCents: cents,
    run: run.map((step) => ({ hours: step.offsetHours, retry: isRetryStep(step.stepType) })),
    recoveredCents,
    wonAtHours,
    steps,
    recovered: usd(recoveredCents),
    fee: usd(fee),
    keep: usd(recoveredCents - fee),
    note:
      wonAtHours === null
        ? note
        : `${note}. ${RECOVERY_FEE_BPS / 100}% fee after ${RECOVERY_MATURITY_DAYS} days.`,
  };
});

/** The one sample payment the page follows from the board's first row to its fee: the first, a soft decline. */
const FIRST_SAMPLE = RECEIPT_SAMPLES[0];
export const SAMPLE_PAYMENT = {
  category: FIRST_SAMPLE?.category ?? "soft",
  wonAtHours: FIRST_SAMPLE?.wonAtHours ?? null,
  amount: `$${(FIRST_SAMPLE?.amountCents ?? 0) / 100}`,
  fee: FIRST_SAMPLE?.fee ?? "",
  keep: FIRST_SAMPLE?.keep ?? "",
  /** The day its recovering retry ran. */
  wonOnDay: Math.round((FIRST_SAMPLE?.wonAtHours ?? 0) / 24),
  holdDays: RECOVERY_MATURITY_DAYS,
} as const;

/** The day an expired card's one retry runs, and only once the customer has updated the card. */
export const EXPIRED_RETRY_DAY = Math.round(
  (RECOVERY_SCHEDULES.expired.find((step) => isRetryStep(step.stepType))?.offsetHours ?? 0) / 24,
);

const DISPUTE_CENTS = 9900;
const DISPUTE_FEE_CENTS = Math.round((DISPUTE_CENTS * DISPUTE_FEE_BPS) / 10_000);

/** The Disputes page's sample: an invented dispute, won, split by the real fee. The days are an example; a bank decides in its own time. */
export const DISPUTE_SAMPLE = {
  reason: "subscription_canceled",
  rows: [
    { when: "Day 0", what: "Dispute opened", outcome: "Evidence drafted" },
    { when: "Day 1", what: "You approved it", outcome: "Sent to Stripe" },
    { when: "Day 19", what: "Bank decided", outcome: `Won ${usd(DISPUTE_CENTS)}`, good: true },
  ] satisfies ReceiptStep[],
  won: usd(DISPUTE_CENTS),
  fee: usd(DISPUTE_FEE_CENTS),
  keep: usd(DISPUTE_CENTS - DISPUTE_FEE_CENTS),
  note: `${DISPUTE_FEE_BPS / 100}% of what you win. Nothing when a dispute is lost.`,
};
