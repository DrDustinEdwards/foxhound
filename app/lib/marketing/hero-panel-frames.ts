// The home hero's panel (components/hero-panel.tsx) as data: the app's Stripe home figures while three sample payments are
// recovered, one frame per payment. Shared with the hero-panel island (islands/hero-panel.ts), which plays the same frames on a
// page that does not hydrate, so this file imports nothing. The labels are the app's own (stripe-app/src/components/Summary.tsx).

interface Frame {
  recovered: string;
  rate: string;
  atRisk: string;
  inRecovery: string;
  holdMs: number;
}

// $3,217.00 failed this sample month: $2,140.00 is back at the start, then $349.00 and $129.00 come back.
export const FRAMES: Frame[] = [
  {
    recovered: "$2,140.00",
    rate: "67%",
    atRisk: "$1,077.00",
    inRecovery: "3 payments in recovery",
    holdMs: 4000,
  },
  {
    recovered: "$2,489.00",
    rate: "77%",
    atRisk: "$728.00",
    inRecovery: "2 payments in recovery",
    holdMs: 4000,
  },
  {
    recovered: "$2,618.00",
    rate: "81%",
    atRisk: "$599.00",
    inRecovery: "1 payment in recovery",
    holdMs: 6000,
  },
];

/** The three payments behind the figures, in the order they come back: frame n has recovered the first n. */
export const HERO_PAYMENTS = [
  { amount: "$349.00", why: "Expired card" },
  { amount: "$129.00", why: "Insufficient funds" },
  { amount: "$599.00", why: "Bank declined" },
];
export const RECOVERED_LABEL = "Recovered";
export const IN_RECOVERY_LABEL = "In recovery";

/** How long a figure that just changed stays marked. */
export const FRESH_MS = 1200;

export const FINAL_FRAME = FRAMES.length - 1;

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
