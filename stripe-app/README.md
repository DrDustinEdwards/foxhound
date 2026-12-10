# Foxhound's Stripe App

The views Stripe shows inside the Dashboard: the onboarding steps after install, and the home overview. Stripe hosts
them in a sandboxed iframe. Their backend is the Worker's `/api/stripe-app/*` (`app/lib/stripe-app/`), called with a
Stripe signature for the Dashboard user and account.

The app uses OAuth (`stripe_api_access_type: oauth`). A person starts on foxhoundapp.com/connect, signed in as an owner,
and Connect Stripe sends them to the app's live-mode install link (the `STRIPE_APP_INSTALL_URL` secret, from the app's
Settings tab in the Stripe Apps dashboard). Stripe sends the browser back to `/stripe-app/installed`, which exchanges the
code for the install's tokens and only records the ask to link. The merchant then confirms in the app, after seeing
whose sign-in asked, so a forwarded link alone never attaches a Stripe account. The install's tokens expire hourly and
are refreshed by `app/lib/stripe-app/tokens.server.ts`.

- `pnpm install`, then `pnpm run check` (typecheck, then vitest at 100% coverage). CI runs the same.
- `stripe apps start` previews the views in a Dashboard you are signed in to (Stripe CLI with the apps plugin).
- Uploading (`stripe apps upload`), submitting for review and publishing are Dustin's call.
