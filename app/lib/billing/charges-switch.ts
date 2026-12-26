// No paying merchant's money moves while this is false. On since 2026-12-26 (Dustin); turning it off is a reviewed
// one-line PR.
export const PLATFORM_CHARGES_ENABLED = true;

// Sales tax on Foxhound's own invoices (Stripe Tax). Off until the Texas permit exists and the registration is added in the Stripe Dashboard; then a reviewed one-line PR. Stripe returns zero tax wherever no registration is active.
export const PLATFORM_TAX_ENABLED = false;
