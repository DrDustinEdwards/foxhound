import { ButtonLink } from "capsomer/react/link";

// Capsomer's panel body pads by --gap above and below and --pad-card beside. A marketing card sets
// both to 24px; the medium card keeps the site's 20px; the small one (the decline code grid) is 16px.
export const CARD = "cap-panel fh-card-lg";

export const CARD_MD = "cap-panel fh-card-md";

export const CARD_SM = "cap-panel fh-card-sm";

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
