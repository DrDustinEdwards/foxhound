import type { DeclineCategory } from "~/lib/constants";
import type { PaymentKind } from "~/lib/recovery/payment-kind";
import type { WinbackRefusal } from "~/lib/recovery/winback-offer";
import type { BillingPeriod } from "~/lib/recovery/schedule";
import type { DisputeFundsMovement, DisputeLiveFields } from "~/lib/disputes/stripe-dispute";
import type { SubscriptionChange } from "~/lib/intelligence/subscription-change";
import type { AccountHealth } from "~/lib/stripe/account-health";

export type WebhookIntent =
  | {
      kind: "intake";
      invoiceId: string;
      customerId: string;
      /** Stored, so a subscription that ends stops only its own payments, and the card-update page can move the subscription itself onto the new card (its default outranks the customer's). */
      subscriptionId: string | null;
      customerEmail: string;
      customerName: string | null;
      amountCents: number;
      currency: string;
      declineCode: string | null;
      declineCategory: DeclineCategory;
      /**
       * TRUE when `next_payment_attempt` is null (Stripe stopped retrying). Hard declines are the exception, decided in
       * handleIntake from the charge's real decline code: Stripe runs their next attempt only after a new payment
       * method is attached (docs.stripe.com/billing/revenue-recovery/smart-retries), so their sequence starts at once.
       */
      stripeGaveUp: boolean;
      /** What failed (failed_payments.kind). Only "invoice" is retried on a stored card; every other kind is
       *  emails with a link to pay. */
      paymentKind: PaymentKind;
      billingPeriod: BillingPeriod | null;
      /** What the invoice's own lines say was bought (failed_payments.plan_name). */
      purchase: string | null;
    }
  | {
      /** payment_intent.payment_failed: a payment failed. Whether it is a one-time payment (no invoice behind it)
       *  is the handler's question, because the event does not say. */
      kind: "one_time_failed";
      paymentIntentId: string;
      /** The email the event itself carries (the receipt address, or the declined payment method's billing
       *  email), null when it carries none. */
      customerEmail: string | null;
      customerName: string | null;
      amountCents: number;
      currency: string;
      declineCode: string | null;
    }
  | {
      /** payment_intent.succeeded: a payment went through. It recovers a failed one-time payment when it is that
       *  same PaymentIntent, or the same customer paying the same amount another way. */
      kind: "one_time_paid";
      paymentIntentId: string;
      customerId: string | null;
      customerEmail: string | null;
      amountCents: number;
      currency: string;
      paidAt: Date | null;
    }
  | {
      /** payment_intent.canceled: the PaymentIntent can never be paid now. */
      kind: "one_time_canceled";
      paymentIntentId: string;
    }
  | {
      /** invoice.marked_uncollectible: Stripe is finished with it. Promotes a stripe_retrying row like a final payment_failed. */
      kind: "stripe_gave_up";
      invoiceId: string;
      billingPeriod: BillingPeriod | null;
      purchase: string | null;
    }
  | {
      /** invoice.voided: can never be paid, so a live recovery stops. */
      kind: "invoice_voided";
      invoiceId: string;
    }
  | {
      kind: "recover";
      invoiceId: string;
      customerId: string | null;
      /** A win-back reactivation is read off THIS subscription's metadata. */
      subscriptionId: string | null;
      /** Stripe's paid_at, not event arrival: attribution compares signals against it, so a late or replayed event cannot credit Foxhound for an earlier payment. */
      paidAt: Date | null;
      amountPaidCents: number;
      currency: string;
    }
  | {
      /** A Checkout Session carrying a win-back sequence id in its metadata: the EXACT reactivation signal. */
      kind: "winback_reactivate";
      sequenceId: string;
    }
  | {
      kind: "stamp_refund";
      paymentIntentId: string;
      /** charge.amount_refunded: cumulative, so a late event never undoes a later one. */
      refundedCents: number;
      /** charge.refunded: the whole charge is refunded, so no fee at all. */
      full: boolean;
    }
  | {
      kind: "stamp_dispute";
      stripeDisputeId: string;
      chargeId: string;
      paymentIntentId: string | null;
      amountCents: number;
      currency: string;
      reason: string;
      status: string;
      evidenceDeadline: Date | null;
      createdAt: Date;
    }
  | { kind: "dispute_resolved"; stripeDisputeId: string; won: boolean }
  | { kind: "inquiry_closed"; stripeDisputeId: string }
  | ({
      kind: "dispute_updated";
      /** The event's own `created`, so a late older update never wins. */
      eventCreatedAt: Date;
      funds: DisputeFundsMovement[];
    } & DisputeLiveFields)
  | { kind: "dispute_funds"; stripeDisputeId: string; funds: DisputeFundsMovement[] }
  | {
      /** customer.deleted: the merchant deleted the customer, whose emails stop and whose personal data goes. */
      kind: "customer_deleted";
      customerId: string;
      customerEmail: string | null;
      customerName: string | null;
    }
  | {
      kind: "winback_start";
      subscriptionId: string;
      customerId: string;
      cancelReason: string | null;
      planName: string | null;
      amountCents: number | null;
      currency: string | null;
      /** Why this subscription may not be offered again; its failed payments still stop. */
      refusal: WinbackRefusal | null;
    }
  | {
      /** customer.updated carrying a card inside the expiring-card lead window. */
      kind: "record_expiring_card";
      customerId: string;
      customerEmail: string;
      customerName: string | null;
      /** The card, when the event already carries it. */
      card: {
        expMonth: number;
        expYear: number;
        brand: string | null;
        last4: string | null;
      } | null;
      /** Otherwise the payment method for the handler to retrieve. */
      paymentMethodId: string | null;
    }
  | {
      /** customer.subscription.updated that scheduled or took back a cancellation, paused or resumed collection, or lowered the amount. */
      kind: "record_subscription_change";
      customerId: string;
      subscriptionId: string;
      currency: string | null;
      occurredAt: Date;
      changes: SubscriptionChange[];
    }
  | {
      /** account.updated; `observedAt` is the event's created time, so a late older event cannot overwrite newer state. */
      kind: "account_health";
      health: AccountHealth;
      observedAt: Date;
    }
  | {
      /** radar.early_fraud_warning.created or .updated. The charge's amount,
       *  currency and customer are read by the handler. */
      kind: "early_fraud_warning";
      created: boolean;
      stripeWarningId: string;
      chargeId: string;
      paymentIntentId: string | null;
      fraudType: string;
      actionable: boolean;
      createdAt: Date;
    }
  | {
      /** invoice.upcoming or trial_will_end: a charge is coming at `chargeAt`, so its card is checked now. Records through the expiring-card table and never sends. */
      kind: "renewal_card_check";
      source: "invoice_upcoming" | "trial_will_end";
      customerId: string;
      /** From the event when it carries them; otherwise read off the customer. */
      customerEmail: string | null;
      customerName: string | null;
      chargeAt: Date;
      /** The charge's payment method sources, as card-change.ts resolves them. */
      invoiceDefault: string | null;
      subscription: string | { default_payment_method: string | null } | null;
    }
  | {
      /** account.application.deauthorized: the grant is already gone at Stripe, so the live connection is marked disconnected and nothing calls deauthorize again. */
      kind: "connection_deauthorized";
    }
  | {
      /** apps.install.deleted: the merchant uninstalled Foxhound's Stripe App. Only a connection the app made
       *  (kind "app") is disconnected; a website OAuth grant on the same account stays. */
      kind: "app_uninstalled";
    }
  | { kind: "ignore"; reason: string };
