import { ButtonLink } from "capsomer/react/link";
// The cards below are Capsomer panels: any page that uses one gets the panel's frame with it.
import "capsomer/panel.css";

// A marketing card is p-6 all round (rounded-[12px] p-6). Capsomer's panel body pads by --gap above and below and --pad-card beside, and the foxhound site sets 20px for the app's cards, so a marketing card sets both to 24px on the panel.
export const CARD = "cap-panel fh-card-lg";

// A p-5 card (the reference pages' sections and link cards): the site's 20px --pad-card, with the body's top and bottom matched to it.
export const CARD_MD = "cap-panel fh-card-md";

// A p-4 card (the decline code library's grid).
export const CARD_SM = "cap-panel fh-card-sm";

// The closing call to action: px-6 py-3 at 1rem semibold, a size up from Capsomer's large button.
export const CTA_BUTTON = "fh-cta-button fh-semibold";

/** The home and pricing pages' closing button: 48px "Connect Stripe" at 1rem, in the comfortable density. */
export function ConnectStripeAction() {
  return (
    <div className="fh-density" data-density="comfortable">
      <ButtonLink to="/audit" className={CTA_BUTTON} variant="primary" size="lg">
        Connect Stripe, it is free
      </ButtonLink>
    </div>
  );
}
