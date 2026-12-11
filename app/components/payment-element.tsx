import { Alert } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import { useEffect, useRef, useState, type FormEvent } from "react";

import "capsomer/banner.css";
import "capsomer/button.css";

import {
  loadStripeJs,
  type StripeElements,
  type StripeJs,
  type StripePaymentElement,
} from "~/lib/stripe/stripe-js";

const GENERIC_ERROR = "We could not process your payment. Please try again.";
const LOAD_ERROR = "The payment form could not load. Please reload this page to try again.";

/**
 * Stripe's Payment Element on an existing PaymentIntent: the customer pays the original payment with a new
 * payment method, so the merchant's own systems see that PaymentIntent succeed. Stripe.js comes from js.stripe.com
 * at runtime. On success Stripe sends the browser to `returnUrl`; a decline stays here with the reason above the
 * button. The client secret is passed in by the page and goes to Stripe.js only.
 */
export function PaymentElementForm({
  publishableKey,
  clientSecret,
  returnUrl,
  buttonLabel,
  notice,
}: {
  publishableKey: string;
  clientSecret: string;
  /** Where Stripe sends the customer after confirming; a path is made absolute on this origin. */
  returnUrl: string;
  buttonLabel: string;
  /** Said above the form before any attempt on this page, such as a decline on the way back. */
  notice?: string;
}) {
  const mountRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const stripeRef = useRef<StripeJs | null>(null);
  const elementsRef = useRef<StripeElements | null>(null);
  const [ready, setReady] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let element: StripePaymentElement | null = null;
    let cancelled = false;
    loadStripeJs().then(
      (Stripe) => {
        const target = mountRef.current;
        if (cancelled || !target) return;
        const stripe = Stripe(publishableKey);
        const elements = stripe.elements({ clientSecret });
        element = elements.create("payment", { layout: "accordion" });
        element.on("ready", () => setReady(true));
        element.on("loaderror", () => setError(LOAD_ERROR));
        element.mount(target);
        stripeRef.current = stripe;
        elementsRef.current = elements;
      },
      () => {
        if (!cancelled) setError(LOAD_ERROR);
      },
    );
    return () => {
      cancelled = true;
      element?.destroy();
      stripeRef.current = null;
      elementsRef.current = null;
    };
  }, [publishableKey, clientSecret]);

  // The message is announced where it appears (role="alert") and takes focus, so a keyboard or screen reader user
  // lands on what went wrong.
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const stripe = stripeRef.current;
    const elements = elementsRef.current;
    if (!stripe || !elements || !ready || confirming) return;
    setConfirming(true);
    setError(null);
    try {
      const result = await stripe.confirmPayment({
        elements,
        confirmParams: { return_url: new URL(returnUrl, location.origin).toString() },
      });
      // Reached only when Stripe did not redirect: the details were refused or incomplete.
      if (result.error) setError(result.error.message || GENERIC_ERROR);
    } catch {
      setError(GENERIC_ERROR);
    }
    setConfirming(false);
  }

  const shown = error ?? notice ?? null;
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
      {/* The element's height is reserved, so the form does not push the button down when Stripe's frame arrives. */}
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
        pending={!ready || confirming}
        pendingLabel={confirming ? "Processing your payment" : "Loading the payment form"}
      >
        {buttonLabel}
      </Button>
    </form>
  );
}
