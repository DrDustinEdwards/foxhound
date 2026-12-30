// What /api/stripe-app/* answers, and the error codes it refuses with. The app in stripe-app/ imports these types as
// they are, so the two sides cannot drift; this file imports nothing for that reason.

/** Money as the backend sends it: one entry per currency, in the currency's minor unit. */
export interface Amount {
  currency: string;
  cents: number;
}

/** What /api/stripe-app/status and /confirm answer: whether this Stripe account, in this mode, is linked. */
export type PanelStatus =
  | { linked: true; livemode: boolean; accountName: string | null; accountId: string }
  | { linked: false; livemode: boolean; pendingEmail: string | null };

/** What /api/stripe-app/summary answers: the linked connection's headline figures, as the console counts them. */
export interface PanelSummary {
  livemode: boolean;
  /** Recovery is off with live Stripe connected: no customer is emailed and no card is retried. */
  recoveryOff: boolean;
  recoveredThisMonth: Amount[];
  recoveryRatePct: number | null;
  atRisk: Amount[];
  activeSequenceCount: number;
  openDisputeCount: number;
  disputesDueSoonCount: number;
  /** How near a deadline counts as due soon. */
  disputesDueSoonHours: number;
}

/** The `error` of a refusal. link_refused carries the plan's kind as its `reason`, approve_failed Stripe's words. */
export type PanelErrorCode =
  | "bad_request"
  | "invalid_signature"
  | "method_not_allowed"
  | "not_found"
  | "not_configured"
  | "no_pending_link"
  | "wrong_code"
  | "code_locked"
  | "link_refused"
  | "not_linked"
  | "not_owner"
  | "approve_failed";

export interface PanelRecovery {
  id: string;
  /** The invoice id (in_...), or for a one-time payment its PaymentIntent id (pi_...). */
  invoiceId: string;
  /** What failed (failed_payments.kind) and its plain label: "Subscription or invoice", "Invoice paid by hand", "Checkout payment", "Payment Link payment" or "One-time payment". */
  kind: string;
  kindLabel: string;
  /** False when the payment carries no customer email, so no email can be sent and there are no steps. */
  hasCustomerEmail: boolean;
  status: string;
  statusLabel: string;
  amountCents: number;
  currency: string;
  detectedAt: string;
  /** Steps sent so far, and when the next one is due (null when none is waiting). */
  stepsSent: number;
  stepsTotal: number;
  nextStepAt: string | null;
  recoveredCents: number | null;
  recoveredAt: string | null;
  /** The payment's page in Foxhound, by way of /open so it opens in this account whichever one the person is on. */
  path: string;
  /** Every step of the sequence in date order: what it is, when it ran or will run, and how it went. */
  steps: PanelStep[];
}

export interface PanelStep {
  /** "Card retry", "Email" or "Card updated". */
  label: string;
  /** When it ran, or when it is scheduled to. */
  at: string;
  /** "Scheduled", "Not needed", "Canceled", "Paid", "Declined", "Skipped", "Sent", "Opened", "Clicked", "Not sent"
   *  or "Done"; a retry that made no charge carries the payment page's words for why (stepResultWords). */
  outcome: string;
}

/** What /api/stripe-app/payment answers: the failed payment Foxhound has for this PaymentIntent, and its disputes. */
export interface PanelPayment {
  recovery: PanelRecovery | null;
  disputes: PanelDispute[];
}

export interface PanelDispute {
  id: string;
  state: string;
  stateLabel: string;
  amountCents: number;
  currency: string;
  reason: string;
  /** Null when nothing is due, as once the merchant has answered in Stripe. */
  evidenceDeadline: string | null;
  path: string;
}

/** One dispute's saved evidence, for the owner to review and approve inside Stripe: /api/stripe-app/dispute. */
export interface PanelDisputeReview {
  dispute: PanelDispute;
  /** The written response, as it will be submitted. */
  narrative: string;
  /** The other evidence fields with a value, labeled as the dispute page labels them. */
  fields: { label: string; value: string }[];
  /** The names of the uploaded evidence files. */
  files: string[];
  /** Which saved evidence this is; approve sends it back, and is refused when it has changed since. */
  evidenceHash: string;
  /** Whether the dispute can still be approved: not yet approved, submitted or resolved. */
  approvable: boolean;
  /** Whether this Stripe user may approve it: the sign-in they confirmed as owns the account. */
  canApprove: boolean;
}
