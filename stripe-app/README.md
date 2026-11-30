# Foxhound's Stripe App

The views Stripe shows inside the Dashboard: the onboarding steps after install, and the home overview. Stripe hosts
them in a sandboxed iframe. Their backend is the Worker's `/api/stripe-app/*` (`app/lib/stripe-app/`), called with a
Stripe signature for the Dashboard user and account.

Linking an install takes two halves: the person signs in on foxhoundapp.com, which only records the request, then
confirms it here, after seeing whose sign-in asked. A forwarded link alone never attaches a Stripe account.

- `pnpm install`, then `pnpm run check` (typecheck, Stripe's ESLint config, Jest at 100% coverage). CI runs the same.
- `stripe apps start` previews the views in a Dashboard you are signed in to (Stripe CLI with the apps plugin).
- Uploading (`stripe apps upload`), submitting for review and publishing are Dustin's call.
