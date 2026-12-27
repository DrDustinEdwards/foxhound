// Shared product metadata. The home page's product cards take key, name and href (copy in home-copy.ts); the /products hub
// (app/routes/products/index.tsx) takes the same, with its card copy from products-hub.ts. Each href is a /product/<name> page, but the audit's, which is /audit.

import {
  DISPUTE_FEE_PERCENT,
  RECOVERY_FEE_PERCENT,
  DISPUTE_FEE_CAP_LABEL,
} from "~/lib/billing/page";

import {
  DECLINE_CATEGORY_COUNT_WORD,
  DISTINCT_SEQUENCE_COUNT,
  RECOVERY_SEQUENCE_DAYS,
  countWord,
} from "./decline-categories";

export type ProductKey = "audit" | "recovery" | "disputes" | "intelligence";

export interface ProductDef {
  key: ProductKey;
  name: string;
  description: string;
  price: string;
  priceLabel?: string;
  href: string;
}

export const PRODUCTS: Record<ProductKey, ProductDef> = {
  audit: {
    key: "audit",
    name: "Audit",
    description: "Free Stripe diagnostic. See what is still unpaid and what Foxhound would add.",
    price: "Free",
    href: "/audit",
  },
  recovery: {
    key: "recovery",
    name: "Recovery",
    description: `AI-written emails and silent retries for up to ${RECOVERY_SEQUENCE_DAYS} days. ${DECLINE_CATEGORY_COUNT_WORD} decline categories run on ${countWord(DISTINCT_SEQUENCE_COUNT).toLowerCase()} sequences.`,
    price: `${RECOVERY_FEE_PERCENT}%`,
    priceLabel: "of what Foxhound recovers",
    href: "/product/recovery",
  },
  disputes: {
    key: "disputes",
    name: "Disputes",
    description:
      "Evidence drafted for every dispute. You approve each submission before it reaches Stripe.",
    price: `${DISPUTE_FEE_PERCENT}%`,
    priceLabel: `of won disputes, capped at ${DISPUTE_FEE_CAP_LABEL} each`,
    href: "/product/disputes",
  },
  intelligence: {
    key: "intelligence",
    name: "Intelligence",
    description:
      "MRR analytics, churn prediction, customer health scoring, and a nightly plain-English summary.",
    price: "Free",
    priceLabel: "for every account",
    href: "/product/intelligence",
  },
};

export const PRODUCT_ORDER: ProductKey[] = ["audit", "recovery", "disputes", "intelligence"];
