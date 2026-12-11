import { formatMoney } from "@dustinedwards/site-runtime/money";
import { Alert, Banner } from "capsomer/react/banner";
import { Button } from "capsomer/react/button";
import type { ReactNode } from "react";
import { Form } from "react-router";

import "capsomer/banner.css";
import "capsomer/button.css";

import { PaymentElementForm } from "~/components/payment-element";
import type { OneTimeState } from "~/lib/card-update/one-time.server";

// The states of /p/:token for a failed one-time payment (a Checkout or Payment Link payment, or any other
// PaymentIntent). The route draws the frame; this is its title, line and body.

/** A state of this page that comes from a one-time payment (the loader's other states are drawn by the route). */
export type OneTimeViewState = Exclude<OneTimeState, { state: "resolved" }>;

const THE_MERCHANT = "the merchant";

function failedLine(amountCents: number, currency: string, merchantName: string | null): string {
  return `Your payment of ${formatMoney(amountCents, currency)} to ${merchantName ?? THE_MERCHANT} did not go through.`;
}

/**
 * The title, the line under it and the body for one state. `busy` is a form navigation in flight; `error` is the
 * action's own message; `token` builds the address Stripe returns the customer to.
 */
export function oneTimeContent(
  loaded: OneTimeViewState,
  options: { token: string; busy: boolean; error?: string },
): { title: string; subtitle?: string; body: ReactNode } {
  switch (loaded.state) {
    case "finish":
      return {
        title: "Finish your payment",
        subtitle: failedLine(loaded.amountCents, loaded.currency, loaded.merchantName),
        body: (
          <>
            {options.error ? <Alert tone="crit">{options.error}</Alert> : null}
            <Form method="post">
              <Button type="submit" variant="primary" pending={options.busy}>
                {options.busy ? "Redirecting..." : "Continue to payment"}
              </Button>
            </Form>
          </>
        ),
      };
    case "pay":
      return {
        title: "Finish your payment",
        subtitle: failedLine(loaded.amountCents, loaded.currency, loaded.merchantName),
        body: (
          <PaymentElementForm
            publishableKey={loaded.publishableKey}
            clientSecret={loaded.clientSecret}
            returnUrl={`/p/${options.token}`}
            buttonLabel={`Pay ${formatMoney(loaded.amountCents, loaded.currency)}`}
            notice={
              loaded.declined
                ? "Your payment did not go through. Check your details or try another payment method."
                : undefined
            }
          />
        ),
      };
    case "paid":
      return {
        title: "Payment received",
        body: <Banner tone="ok">Your payment went through. Thank you.</Banner>,
      };
    case "processing":
      return {
        title: "Payment processing",
        body: (
          <Banner tone="ok">
            Your payment is being processed. You do not need to do anything else.
          </Banner>
        ),
      };
    case "canceled":
      return {
        title: "Nothing to pay here",
        body: (
          <Banner tone="ok">
            {loaded.merchantName ?? "The merchant"} canceled this payment, so nothing is owed here.
          </Banner>
        ),
      };
    case "unavailable":
      return {
        title: "This payment can't be finished here",
        body: (
          <Banner tone="warn">
            This payment can no longer be finished from this link. Please contact{" "}
            {loaded.merchantName ?? THE_MERCHANT}.
          </Banner>
        ),
      };
  }
}
