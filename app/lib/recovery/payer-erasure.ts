import type { failedPayments, recoverySteps } from "~/db";

// What erasing a payer clears from the rows that are kept: used when a merchant deletes one customer
// (webhooks/customer-deleted.ts) and when a merchant deletes their account (auth/account-scrub.server.ts).

/** failed_payments. The email is NOT NULL in the schema, so it becomes an empty string: relaxing NOT NULL on D1 means
 *  recreating the table. */
export const PAYER_COLUMNS_ERASED = {
  customerEmail: "",
  customerName: null,
  customerSince: null,
  notes: null,
  cardBrand: null,
  cardCountry: null,
  cardFunding: null,
  subscriptionStart: null,
  customerAgeDays: null,
} satisfies Partial<typeof failedPayments.$inferInsert>;

/** recovery_steps: the emails as they were written, and an error that can repeat an address. */
export const STEP_TEXT_ERASED = {
  aiSubject: null,
  aiBodyHtml: null,
  customBody: null,
  lastAttemptError: null,
} satisfies Partial<typeof recoverySteps.$inferInsert>;
