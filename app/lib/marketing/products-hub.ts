import { AUDIT_LOOKBACK_DAYS } from "~/lib/constants";
import {
  DISPUTE_FEE_PERCENT,
  RECOVERY_FEE_PERCENT,
  DISPUTE_FEE_CAP_LABEL,
} from "~/lib/billing/page";

import type { ProductKey } from "./products";

// The /products hub's card copy (the home page reads products.ts). Numbers come from the pricing constants.
// "of what Foxhound recovers" because stripe_baseline recoveries are never billed (isBillableRecoveryRow).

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
    price: `${RECOVERY_FEE_PERCENT}% of what Foxhound recovers`,
  },
  disputes: {
    description: "Foxhound drafts your chargeback response for you to approve.",
    price: `${DISPUTE_FEE_PERCENT}% of won disputes, capped at ${DISPUTE_FEE_CAP_LABEL} each`,
  },
  intelligence: {
    description: "Each customer gets a health score from 0 to 100.",
    price: "Free",
  },
};
