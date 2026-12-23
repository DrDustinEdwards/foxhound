import { ButtonLink } from "capsomer/react/link";

// The closing call to action: 48px tall at 1rem semibold, a size up from Capsomer's large button.
export const CTA_BUTTON = "fh-cta-button fh-semibold";

/** The home and pricing pages' closing button: 48px "Connect Stripe" at 1rem, in the comfortable density. It goes to /connect, the Stripe App install, never to the free audit's Stripe Connect grant. */
export function ConnectStripeAction() {
  return (
    <div className="fh-density" data-density="comfortable">
      <ButtonLink to="/connect" className={CTA_BUTTON} variant="primary" size="lg">
        Connect Stripe, it is free
      </ButtonLink>
    </div>
  );
}
