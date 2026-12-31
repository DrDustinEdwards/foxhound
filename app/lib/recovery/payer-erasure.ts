import type { failedPayments, recoverySteps } from "~/db";

// Used when a merchant deletes one customer and when a merchant deletes their account.

/** customerEmail is NOT NULL, so it becomes "": relaxing NOT NULL on D1 means recreating the table. */
export const PAYER_COLUMNS_ERASED = {
  customerEmail: "",
  customerName: null,
  customerSince: null,
  planName: null,
  notes: null,
  cardBrand: null,
  cardCountry: null,
  cardFunding: null,
  subscriptionStart: null,
  customerAgeDays: null,
} satisfies Partial<typeof failedPayments.$inferInsert>;

/** The emails as written, and an error that can repeat an address. */
export const STEP_TEXT_ERASED = {
  aiSubject: null,
  aiBodyHtml: null,
  customBody: null,
  lastAttemptError: null,
} satisfies Partial<typeof recoverySteps.$inferInsert>;
