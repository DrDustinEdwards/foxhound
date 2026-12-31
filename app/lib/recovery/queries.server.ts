import {
  and,
  asc,
  desc,
  eq,
  gte,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
  count,
} from "drizzle-orm";
import { likeContains } from "@dustinedwards/site-runtime/d1";
import { currencyExponent } from "@dustinedwards/site-runtime/money";
import { byAccountActive } from "~/db/scope";
import {
  type Db,
  disputes,
  expiringCardAlerts,
  failedPayments,
  recoveredPayments,
  recoverySteps,
  stripeConnections,
  winBackSequences,
} from "~/db";
import {
  FAILED_PAYMENT_STATUS_ACTIVE,
  FAILED_PAYMENT_STATUS_CANCELLED,
  FAILED_PAYMENT_STATUS_UNRECOVERED,
} from "~/lib/constants";
import { parsePage } from "capsomer/behavior/pagination";
import { RESOLVED_DISPUTE_STATES } from "~/lib/disputes/labels";
import {
  parsePaymentsAmount,
  parsePaymentsPageSize,
  parsePaymentsSort,
  parsePaymentsTimeRange,
} from "~/lib/recovery/payments-list";
import { resolvePaymentTimeRangeCutoff } from "~/lib/recovery/time-range";

// Recovery read models, account-scoped and read-only.

export type FailedPaymentRow = typeof failedPayments.$inferSelect;
export type RecoveryStepRow = typeof recoverySteps.$inferSelect;
type RecoveredPaymentRow = typeof recoveredPayments.$inferSelect;
export type WinBackSequenceRow = typeof winBackSequences.$inferSelect;
export type ExpiringCardAlertRow = typeof expiringCardAlerts.$inferSelect;

export type FailedPaymentSort = "newest" | "oldest" | "amount_desc" | "amount_asc";
export type FailedPaymentPageSize = 10 | 25 | 50 | 100 | "all";

/** Every filter but status, sort and pagination; status pills count over these. */
export interface FailedPaymentFilterInput {
  search: string | null;
  declineCategory: string | null;
  /** The "time" dropdown. */
  detectedAfterMs: number | null;
  amountMinCents: number | null;
  amountMaxCents: number | null;
  /** The amount range matches only payments in this currency. */
  amountCurrency?: string | null;
}

export interface FailedPaymentFilters extends FailedPaymentFilterInput {
  status: string | null;
  sort: FailedPaymentSort;
  page: number;
  pageSize: FailedPaymentPageSize;
}

export interface FailedPaymentListResult {
  payments: FailedPaymentRow[];
  totalCount: number;
  page: number;
  totalPages: number;
  pageSize: FailedPaymentPageSize;
}

export function baseFailedPaymentConditions(accountId: string): (SQL | undefined)[] {
  return [
    byAccountActive(failedPayments.accountId, failedPayments.deletedAt, accountId),
    eq(failedPayments.isRenewalNoise, false),
  ];
}

/** Status is not one: the paginated list adds it itself. */
function applyFailedPaymentFilters(
  conditions: (SQL | undefined)[],
  filters: FailedPaymentFilterInput,
): void {
  if (filters.search) {
    const term = filters.search;
    conditions.push(
      or(
        likeContains(failedPayments.customerName, term),
        likeContains(failedPayments.customerEmail, term),
        likeContains(failedPayments.planName, term),
      ),
    );
  }
  if (filters.declineCategory)
    conditions.push(eq(failedPayments.declineCategory, filters.declineCategory));
  if (filters.detectedAfterMs !== null) {
    conditions.push(gte(failedPayments.detectedAt, new Date(filters.detectedAfterMs)));
  }
  if (
    filters.amountCurrency &&
    (filters.amountMinCents !== null || filters.amountMaxCents !== null)
  )
    conditions.push(eq(failedPayments.currency, filters.amountCurrency));
  if (filters.amountMinCents !== null)
    conditions.push(gte(failedPayments.amountCents, filters.amountMinCents));
  if (filters.amountMaxCents !== null)
    conditions.push(lte(failedPayments.amountCents, filters.amountMaxCents));
}

/** Cap on the "all" page size, so one request cannot load a whole large account. */
const ALL_ROWS_CAP = 5000;

/** Every filter and the sort run in SQL. */
export async function listFilteredFailedPayments(
  db: Db,
  accountId: string,
  filters: FailedPaymentFilters,
): Promise<FailedPaymentListResult> {
  const conditions = baseFailedPaymentConditions(accountId);
  applyFailedPaymentFilters(conditions, filters);
  if (filters.status) conditions.push(eq(failedPayments.status, filters.status));
  const where = and(...conditions);

  const [{ n: totalCount }] = await db
    .select({ n: sql<number>`count(*)` })
    .from(failedPayments)
    .where(where);

  const isAll = filters.pageSize === "all";
  const count = Number(totalCount);
  const pageSize =
    filters.pageSize === "all" ? Math.min(ALL_ROWS_CAP, Math.max(1, count)) : filters.pageSize;
  const totalPages = isAll ? 1 : Math.max(1, Math.ceil(count / pageSize));
  const page = isAll ? 1 : Math.min(Math.max(1, filters.page), totalPages);

  const orderBy =
    filters.sort === "oldest"
      ? [asc(failedPayments.detectedAt)]
      : filters.sort === "amount_desc"
        ? [desc(failedPayments.amountCents)]
        : filters.sort === "amount_asc"
          ? [asc(failedPayments.amountCents)]
          : [desc(failedPayments.detectedAt)];

  const payments = await db
    .select()
    .from(failedPayments)
    .where(where)
    // Ties broken by id, so a row is on one page only.
    .orderBy(...orderBy, asc(failedPayments.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return { payments, totalCount: count, page, totalPages, pageSize: filters.pageSize };
}

export interface AmountBounds {
  minCents: number;
  maxCents: number;
  /** An amount filter matches only this currency: 10000 is $100 in USD but ¥10000 in JPY. */
  currency: string;
  /** The account's most common currency. */
  defaultCurrency: string;
  /** Most common first. */
  currencies: string[];
}

/** In major units. */
const AMOUNT_BOUNDS_STEP_MAJOR = 100;

/** 0 up to the account's highest failed amount in one currency, rounded up to the next 100 major units. */
async function getAmountBounds(
  db: Db,
  accountId: string,
  wanted?: string | null,
): Promise<AmountBounds> {
  const rows = await db
    .select({
      currency: failedPayments.currency,
      n: sql<number>`count(*)`,
      max: sql<number>`max(${failedPayments.amountCents})`,
    })
    .from(failedPayments)
    .where(and(...baseFailedPaymentConditions(accountId)))
    .groupBy(failedPayments.currency)
    .orderBy(desc(sql`count(*)`), asc(failedPayments.currency));
  const defaultCurrency = rows[0]?.currency ?? "usd";
  const row = rows.find((r) => r.currency === wanted?.toLowerCase()) ?? rows[0];
  const currency = row?.currency ?? defaultCurrency;
  const step = AMOUNT_BOUNDS_STEP_MAJOR * 10 ** currencyExponent(currency);
  const maxCents = Math.max(step, Math.ceil((row?.max ?? 0) / step) * step);
  return {
    minCents: 0,
    maxCents,
    currency,
    defaultCurrency,
    currencies: rows.map((r) => r.currency),
  };
}

/** Shared by the page and its CSV export, so the export is the rows on screen. A handle on its own end is no
 *  filter. */
export async function readPaymentFilters(
  db: Db,
  accountId: string,
  params: URLSearchParams,
  nowMs: number,
) {
  const time = parsePaymentsTimeRange(params.get("time"));
  const bounds = await getAmountBounds(db, accountId, params.get("currency"));
  const amountMinParsed = parsePaymentsAmount(
    params.get("amountMin"),
    bounds.minCents,
    bounds.maxCents,
  );
  const amountMaxParsed = parsePaymentsAmount(
    params.get("amountMax"),
    bounds.minCents,
    bounds.maxCents,
  );
  const input: FailedPaymentFilterInput = {
    search: params.get("q")?.trim() || null,
    declineCategory: params.get("category") || null,
    detectedAfterMs: resolvePaymentTimeRangeCutoff(time, nowMs),
    amountMinCents:
      amountMinParsed !== null && amountMinParsed > bounds.minCents ? amountMinParsed : null,
    amountMaxCents:
      amountMaxParsed !== null && amountMaxParsed < bounds.maxCents ? amountMaxParsed : null,
    amountCurrency: bounds.currency,
  };
  const filters: FailedPaymentFilters = {
    ...input,
    status: params.get("status") || null,
    sort: parsePaymentsSort(params.get("sort")),
    page: parsePage(params.get("page")),
    pageSize: parsePaymentsPageSize(params.get("perPage")),
  };
  return { input, filters, time, bounds, amountMinParsed, amountMaxParsed };
}

export interface PaymentStatusCounts {
  all: number;
  active: number;
  recovered: number;
  failedUnrecovered: number;
  /** Merchant-stopped, kept apart from failedUnrecovered: the engine did not run out of road. */
  cancelled: number;
}

export function tallyStatusCounts(rows: readonly PaymentSummaryRow[]): PaymentStatusCounts {
  const counted = new Map(rows.map((r) => [r.status, r.n]));
  const of = (status: string) => counted.get(status) ?? 0;
  return {
    all: rows.reduce((total, r) => total + r.n, 0),
    active: of(FAILED_PAYMENT_STATUS_ACTIVE),
    recovered: of("recovered"),
    failedUnrecovered: of(FAILED_PAYMENT_STATUS_UNRECOVERED),
    cancelled: of(FAILED_PAYMENT_STATUS_CANCELLED),
  };
}

/** Counted in SQL, so a large account's rows are not read to count them. */
function countByStatus(db: Db, where: SQL | undefined): Promise<PaymentSummaryRow[]> {
  return db
    .select({ status: failedPayments.status, n: count() })
    .from(failedPayments)
    .where(where)
    .groupBy(failedPayments.status);
}

/** For the whole account, ignoring every filter: the summary cards. */
export async function getGlobalPaymentStatusCounts(
  db: Db,
  accountId: string,
): Promise<PaymentStatusCounts> {
  return tallyStatusCounts(await countByStatus(db, and(...baseFailedPaymentConditions(accountId))));
}

export interface PaymentSummaryRow {
  status: string;
  n: number;
}

/** Every filter but status, unpaginated, so each status pill counts what picking it would show. */
export async function listPaymentSummaryRows(
  db: Db,
  accountId: string,
  filters: FailedPaymentFilterInput,
): Promise<PaymentSummaryRow[]> {
  const conditions = baseFailedPaymentConditions(accountId);
  applyFailedPaymentFilters(conditions, filters);
  return countByStatus(db, and(...conditions));
}

export async function listActiveFailedPayments(
  db: Db,
  accountId: string,
): Promise<FailedPaymentRow[]> {
  return db
    .select()
    .from(failedPayments)
    .where(
      and(
        ...baseFailedPaymentConditions(accountId),
        eq(failedPayments.status, FAILED_PAYMENT_STATUS_ACTIVE),
      ),
    )
    .orderBy(desc(failedPayments.detectedAt));
}

interface PreviousFailureRow {
  id: string;
  detectedAt: Date;
  declineCategory: string;
  status: string;
  amountCents: number;
  currency: string;
}

export interface FailedPaymentDetail {
  failedPayment: FailedPaymentRow;
  steps: RecoveryStepRow[];
  recovery: RecoveredPaymentRow | null;
  previousFailures: PreviousFailureRow[];
  /** 12x the average recovered payment; null with fewer than two. */
  estimatedLtvCents: number | null;
  openDisputes: { id: string }[];
  /** A test-mode connection links to Stripe's /test/ pages; no connection on record reads as live. */
  livemode: boolean;
}

/** Null when the id does not exist or belongs to another account. */
export async function getFailedPaymentDetail(
  db: Db,
  accountId: string,
  failedPaymentId: string,
): Promise<FailedPaymentDetail | null> {
  const rows = await db
    .select()
    .from(failedPayments)
    .where(and(eq(failedPayments.id, failedPaymentId), eq(failedPayments.accountId, accountId)))
    .limit(1);
  const failedPayment = rows[0];
  if (!failedPayment) return null;

  // A guest has no customer id: "" would match every other guest, so it has no history.
  const customerId = failedPayment.stripeCustomerId;
  const guest = customerId === "";
  const [steps, recoveries, previousFailures, customerRecovered, openDisputes, connection] =
    await Promise.all([
      db
        .select()
        .from(recoverySteps)
        .where(
          and(
            eq(recoverySteps.failedPaymentId, failedPaymentId),
            eq(recoverySteps.accountId, accountId),
          ),
        ),
      db
        .select()
        .from(recoveredPayments)
        .where(
          and(
            eq(recoveredPayments.failedPaymentId, failedPaymentId),
            eq(recoveredPayments.accountId, accountId),
          ),
        ),
      guest
        ? []
        : db
            .select({
              id: failedPayments.id,
              detectedAt: failedPayments.detectedAt,
              declineCategory: failedPayments.declineCategory,
              status: failedPayments.status,
              amountCents: failedPayments.amountCents,
              currency: failedPayments.currency,
            })
            .from(failedPayments)
            .where(
              and(
                eq(failedPayments.accountId, accountId),
                eq(failedPayments.stripeCustomerId, customerId),
                ne(failedPayments.id, failedPaymentId),
                isNull(failedPayments.deletedAt),
              ),
            )
            .orderBy(desc(failedPayments.detectedAt))
            .limit(5),
      guest
        ? []
        : db
            .select({ amountCents: recoveredPayments.amountCents })
            .from(recoveredPayments)
            .innerJoin(failedPayments, eq(recoveredPayments.failedPaymentId, failedPayments.id))
            .where(
              and(
                eq(recoveredPayments.accountId, accountId),
                eq(failedPayments.stripeCustomerId, customerId),
                // One currency: the figure is shown in this payment's.
                eq(recoveredPayments.currency, failedPayment.currency),
              ),
            ),
      // "Open" derives from RESOLVED_DISPUTE_STATES, as isDisputeResolved does, so the two cannot drift.
      guest
        ? []
        : db
            .select({ id: disputes.id })
            .from(disputes)
            .where(
              and(
                eq(disputes.accountId, accountId),
                eq(disputes.stripeCustomerId, customerId),
                notInArray(disputes.state, [...RESOLVED_DISPUTE_STATES]),
              ),
            )
            .orderBy(desc(disputes.createdAt)),
      failedPayment.stripeConnectionId
        ? db
            .select({ livemode: stripeConnections.livemode })
            .from(stripeConnections)
            .where(eq(stripeConnections.id, failedPayment.stripeConnectionId))
            .limit(1)
        : [],
    ]);

  return {
    failedPayment,
    steps: [...steps].sort((a, b) => (a.stepNumber ?? 0) - (b.stepNumber ?? 0)),
    recovery: recoveries[0] ?? null,
    previousFailures,
    estimatedLtvCents: estimateCustomerLtvCents(customerRecovered.map((r) => r.amountCents)),
    openDisputes,
    livemode: connection[0]?.livemode ?? true,
  };
}

export function estimateCustomerLtvCents(amounts: number[]): number | null {
  if (amounts.length < 2) return null;
  const sum = amounts.reduce((total, cents) => total + cents, 0);
  return Math.round((sum / amounts.length) * 12);
}
