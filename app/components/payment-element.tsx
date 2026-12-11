import { Alert } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useFetcher } from "react-router";

import "capsomer/banner.css";
import "capsomer/button.css";

import {
  loadStripeJs,
  type StripeElements,
  type StripeJs,
  type StripePaymentElement,
} from "~/lib/stripe/stripe-js";
import type { PayElementsOptions } from "~/lib/card-update/one-time.server";

const GENERIC_ERROR = "We could not process your payment. Please try again.";
const LOAD_ERROR = "The payment form could not load. Please reload this page to try again.";

/**
 * Stripe's Payment Element for an existing PaymentIntent: the customer pays the original payment with a new payment
 * method, so the merchant's own systems see that PaymentIntent succeed. Stripe gives Foxhound no client secret for
 * it, so the Element runs in deferred mode (amount, currency and the PaymentIntent's own payment method types) and
 * Pay makes a ConfirmationToken with the merchant's publishable key, which this page's action confirms the
 * PaymentIntent with (docs.stripe.com/payments/finalize-payments-on-the-server). The action answers with a redirect
 * (to Stripe for 3D Secure or a bank's page, or back here once paid) or with the reason, shown above the button.
 * Stripe.js comes from js.stripe.com at runtime.
 */
export function PaymentElementForm({
  publishableKey,
  options,
  returnUrl,
  buttonLabel,
  notice,
}: {
  publishableKey: string;
  /** The deferred-mode options, from the PaymentIntent (one-time.server.ts, elementsOptionsFor). */
  options: PayElementsOptions;
  /** Where Stripe sends the customer after a step on its side; a path is made absolute on this origin. */
  returnUrl: string;
  buttonLabel: string;
  /** Said above the form before any attempt on this page, such as a decline on the way back. */
  notice?: string;
}) {
  const mountRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const stripeRef = useRef<StripeJs | null>(null);
  const elementsRef = useRef<StripeElements | null>(null);
  const fetcher = useFetcher<{ error?: string }>();
  const [ready, setReady] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The effect re-runs only when what the Element is made from changes, not on every render's new object.
  const optionsKey = JSON.stringify(options);

  useEffect(() => {
    let element: StripePaymentElement | null = null;
    let canceled = false;
    loadStripeJs().then(
      (Stripe) => {
        const target = mountRef.current;
        if (canceled || !target) return;
        // Stripe.js throws an integration error for options it refuses: shown as the load error, never a form that
        // stays "Loading" for good.
        try {
          const stripe = Stripe(publishableKey);
          const elements = stripe.elements({ mode: "payment", ...JSON.parse(optionsKey) });
          element = elements.create("payment", { layout: "accordion" });
          element.on("ready", () => setReady(true));
          element.on("loaderror", () => setError(LOAD_ERROR));
          element.mount(target);
          stripeRef.current = stripe;
          elementsRef.current = elements;
        } catch {
          setError(LOAD_ERROR);
        }
      },
      () => {
        if (!canceled) setError(LOAD_ERROR);
      },
    );
    return () => {
      canceled = true;
      element?.destroy();
      stripeRef.current = null;
      elementsRef.current = null;
    };
  }, [publishableKey, optionsKey]);

  const sending = fetcher.state !== "idle";
  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const stripe = stripeRef.current;
    const elements = elementsRef.current;
    if (!stripe || !elements || !ready || preparing || sending) return;
    setPreparing(true);
    setError(null);
    try {
      const submitted = await elements.submit();
      if (submitted.error) {
        setError(submitted.error.message || GENERIC_ERROR);
      } else {
        const made = await stripe.createConfirmationToken({
          elements,
          params: { return_url: new URL(returnUrl, location.origin).toString() },
        });
        if (made.error || !made.confirmationToken) {
          setError(made.error?.message || GENERIC_ERROR);
        } else {
          void fetcher.submit(
            { confirmation_token: made.confirmationToken.id },
            { method: "post" },
          );
        }
      }
    } catch {
      setError(GENERIC_ERROR);
    }
    setPreparing(false);
  }

  // The action's answer stands until the next press, which clears the form's own message and starts a new request.
  const answered = sending || preparing ? null : (fetcher.data?.error ?? null);
  const shown = error ?? answered ?? notice ?? null;
  const busy = preparing || sending;

  // The message is announced where it appears (role="alert") and takes focus, so a keyboard or screen reader user
  // lands on what went wrong.
  useEffect(() => {
    if (error || answered) errorRef.current?.focus();
  }, [error, answered]);
  return (
    <form
      onSubmit={(event) => {
        void onSubmit(event);
      }}
      noValidate
    >
      <div ref={errorRef} tabIndex={-1} className="fh-pay-message">
        {shown ? <Alert tone="crit">{shown}</Alert> : null}
      </div>
      <div
        ref={mountRef}
        className="fh-pay-element"
        role="group"
        aria-label="Payment details"
        aria-busy={!ready && !error}
      />
      <Button
        type="submit"
        variant="primary"
        pending={!ready || busy}
        pendingLabel={busy ? "Processing your payment" : "Loading the payment form"}
      >
        {buttonLabel}
      </Button>
    </form>
  );
}
