import {
  DISPUTE_FEE_PERCENT,
  RECOVERY_FEE_PERCENT,
  DISPUTE_FEE_CAP_LABEL,
} from "~/lib/billing/page";

import type { ProductKey } from "./products";

// The /products hub's card copy. Hub only: the home page reads the shared description and price in products.ts. Names and hrefs
// come from products.ts. Every number is read from Foxhound's pricing constants, never typed; the price is one string per card.
// Truthfulness: Recovery says "of Foxhound-attributed recoveries" because stripe_baseline recoveries are never billed
// (app/lib/billing/billable-predicates.ts, isBillableRecoveryRow); Disputes names the per-dispute fee cap (DISPUTE_FEE_CAP_CENTS,
// applied in app/lib/billing/run.ts), as /pricing does; Intelligence says "Free" because it is free on every account.

export interface HubCardCopy {
  description: string;
  /** The price as the row's plate says it. */
  price: string;
  free?: boolean;
}

export const HUB_COPY: Record<ProductKey, HubCardCopy> = {
  audit: {
    description: "Full Stripe diagnostic. See what is leaking in 30 seconds.",
    price: "Free",
    free: true,
  },
  recovery: {
    description: "Failed payment recovery for Stripe merchants",
    price: `${RECOVERY_FEE_PERCENT}% of recovered`,
  },
  disputes: {
    description: "Chargeback response and recovery. Pay only on success.",
    price: `${DISPUTE_FEE_PERCENT}% of won, max ${DISPUTE_FEE_CAP_LABEL}`,
  },
  intelligence: {
    description: "MRR analytics, churn prediction, customer health scoring, monthly narrative",
    price: "Free",
    free: true,
  },
};
