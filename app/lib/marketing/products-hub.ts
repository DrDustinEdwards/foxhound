import { AUDIT_LOOKBACK_DAYS } from "~/lib/constants";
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
  price: string;
}

export const HUB_COPY: Record<ProductKey, HubCardCopy> = {
  audit: {
    description: `See what failed in your Stripe account in the last ${AUDIT_LOOKBACK_DAYS} days.`,
    price: "Free",
  },
  recovery: {
    description: "Foxhound retries the card and emails your customer.",
    price: `${RECOVERY_FEE_PERCENT}% of Foxhound-attributed recoveries`,
  },
  disputes: {
    description: "Foxhound drafts your chargeback response for you to approve.",
    price: `${DISPUTE_FEE_PERCENT}% on wins, capped at ${DISPUTE_FEE_CAP_LABEL}`,
  },
  intelligence: {
    description: "Each customer gets a health score from 0 to 100.",
    price: "Free",
  },
};
