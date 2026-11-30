// The shapes of the Stripe App's detail panels: what /api/stripe-app/invoice and /customer answer. The app in
// stripe-app/ imports these types as they are, so the two sides cannot drift; this file imports nothing for that
// reason.

export interface PanelRecovery {
  id: string;
  invoiceId: string;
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
  /** The payment's page in Foxhound. */
  path: string;
}

export interface PanelDispute {
  id: string;
  state: string;
  stateLabel: string;
  amountCents: number;
  currency: string;
  reason: string;
  evidenceDeadline: string | null;
  path: string;
}
