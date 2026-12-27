# Foxhound's Stripe App

The views Stripe shows inside the Dashboard: the onboarding steps after install, the home overview, the settings page, and a panel on each invoice, customer and payment page. Stripe hosts
them in a sandboxed iframe. Their backend is the Worker's `/api/stripe-app/*` (`app/lib/stripe-app/`), called with a
Stripe signature for the Dashboard user and account.

The app uses OAuth (`stripe_api_access_type: oauth`). A person starts on foxhoundapp.com/connect, signed in as an owner,
and Connect Stripe sends them to one of the app's three public install links from its page in the Stripe Apps dashboard:
live mode (`STRIPE_APP_INSTALL_URL`), the merchant's test mode (`STRIPE_APP_TEST_INSTALL_URL`) or a sandbox
(`STRIPE_APP_SANDBOX_INSTALL_URL`). Each place has its own publishing key and webhook endpoint (`env.d.ts`); Stripe's
reviewers test in test mode. Stripe sends the browser back to `/stripe-app/installed`, which exchanges the
code for the install's tokens and links it when that person started on /connect in the same browser. Any other install
only records the ask to link, and the merchant confirms it in the app, after seeing whose sign-in asked. An owner linked
the first way confirms once too, the first time they approve a dispute in Stripe, so Foxhound knows which Stripe user
they are. Confirm opens `/stripe-app/authorize`, Stripe's PKCE flow for apps
(docs.stripe.com/stripe-apps/pkce-oauth-flow), where that sign-in approves, and the Dashboard hands the code back to
the app, which confirms with it and its verifier. So a forwarded link alone never attaches a Stripe account, and the
Stripe user who confirms is the person who asked. Every call the app makes is signed
for its one route and object (`src/lib/foxhound.ts`). The install's tokens expire hourly and are refreshed by
`app/lib/stripe-app/tokens.server.ts`.

- `pnpm install`, then `pnpm run check` (typecheck, then vitest at 100% coverage). CI runs the same.
- `stripe apps start` previews the views in a Dashboard you are signed in to (Stripe CLI with the apps plugin).
- Uploading (`stripe apps upload`), submitting for review and publishing are Dustin's call.
