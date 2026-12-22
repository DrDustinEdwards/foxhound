import { formatMoney } from "@dustinedwards/site-runtime/money";
import { Alert, Banner } from "capsomer/react/banner";
import { ButtonLink } from "capsomer/react/link";
import type { ReactNode } from "react";

import "capsomer/banner.css";
import "capsomer/button.css";

import { PaymentElementForm } from "~/components/payment-element";
import type { OneTimeState } from "~/lib/card-update/one-time.server";

// The states of /p/:token for a failed one-time payment (a Checkout or Payment Link payment, or any other
// PaymentIntent). The route draws the frame; this is its title, line and body.

/** A state of this page that comes from a one-time payment (the loader's other states are drawn by the route). */
export type OneTimeViewState = Exclude<OneTimeState, { state: "resolved" }>;

const THE_MERCHANT = "the merchant";

/** Each state's heading, which is also the tab's title. */
export const ONE_TIME_TITLES: Record<OneTimeViewState["state"], string> = {
  finish: "Finish your payment",
  pay: "Finish your payment",
  paid: "Payment received",
  processing: "Payment processing",
  canceled: "Nothing to pay here",
  unavailable: "This payment can't be finished here",
};

/** What failed, as this page says it for every kind of payment. `purchase` is what it was for, when Stripe named it. */
export function failedLine(payment: {
  amountCents: number;
  currency: string;
  merchantName?: string | null;
  purchase?: string | null;
}): string {
  const amount = formatMoney(payment.amountCents, payment.currency);
  const what = payment.purchase ? ` for ${payment.purchase}` : "";
  return `Your payment of ${amount} to ${payment.merchantName ?? THE_MERCHANT}${what} did not go through.`;
}

/** The line under the heading and the body for one state. `token` builds the checkout button's link. */
export function oneTimeContent(
  loaded: OneTimeViewState & { purchase?: string | null },
  token: string,
): { subtitle?: string; body: ReactNode } {
  switch (loaded.state) {
    case "finish":
      return {
        subtitle: failedLine(loaded),
        body: (
          <>
            {loaded.openFailed ? (
              <Alert tone="crit">Could not open the payment page. Please try again.</Alert>
            ) : null}
            <ButtonLink href={`/p/${token}?go=1`} variant="primary">
              Continue to payment
            </ButtonLink>
          </>
        ),
      };
    case "pay":
      return {
        subtitle: failedLine(loaded),
        body: (
          <PaymentElementForm
            publishableKey={loaded.publishableKey}
            options={loaded.elements}
            returnUrl={`/p/${token}`}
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
        body: <Banner tone="ok">Your payment went through. Thank you.</Banner>,
      };
    case "processing":
      return {
        body: (
          <Banner tone="ok">
            Your payment is being processed. You do not need to do anything else.
          </Banner>
        ),
      };
    case "canceled":
      return {
        body: (
          <Banner tone="ok">
            {loaded.merchantName ?? "The merchant"} canceled this payment, so nothing is owed here.
          </Banner>
        ),
      };
    case "unavailable":
      return {
        body: (
          <Banner tone="warn">
            This payment can no longer be finished from this link. Please contact{" "}
            {loaded.merchantName ?? THE_MERCHANT}.
          </Banner>
        ),
      };
  }
}
