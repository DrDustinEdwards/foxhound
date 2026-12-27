// The /recovery/payments query string.

import type { Params } from "capsomer/behavior/filter-bar";

import type { AmountBounds, FailedPaymentPageSize, FailedPaymentSort } from "./queries.server";
import type { PaymentTimeRange } from "./time-range";

/** The loader's `filters`, as a URL round-trips it. */
export interface PaymentFilterState {
  search: string;
  status: string;
  declineCategory: string;
  time: PaymentTimeRange;
  sort: FailedPaymentSort;
  pageSize: FailedPaymentPageSize;
  amountMinCents: number;
  amountMaxCents: number;
}

export interface BuildPaymentParamsOptions {
  /** A handle resting on its own bound is not a filter, so its param is omitted. */
  bounds: AmountBounds;
  /** Omitted from the URL when unchanged. */
  defaultPageSize: FailedPaymentPageSize;
  /** An empty string clears a param. */
  overrides?: Partial<Record<string, string>>;
}

/** For Capsomer's `withParams`, which leaves out empty or null values. */
export function buildPaymentParams(
  filters: PaymentFilterState,
  { bounds, defaultPageSize, overrides = {} }: BuildPaymentParamsOptions,
): Params {
  return {
    q: filters.search,
    status: filters.status,
    category: filters.declineCategory,
    time: filters.time === "all" ? null : filters.time,
    sort: filters.sort === "newest" ? null : filters.sort,
    perPage: filters.pageSize === defaultPageSize ? null : String(filters.pageSize),
    currency: bounds.currency === bounds.defaultCurrency ? null : bounds.currency,
    amountMin: filters.amountMinCents > bounds.minCents ? String(filters.amountMinCents) : null,
    amountMax: filters.amountMaxCents < bounds.maxCents ? String(filters.amountMaxCents) : null,
    ...overrides,
  };
}
