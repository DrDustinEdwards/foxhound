# CLAUDE.md - foxhound

Foxhound, https://foxhoundapp.com: failed-payment recovery and disputes for Stripe merchants. Fees are `foxhound/PRICING.md` in Capsid.

## Rules for this repo

- **Tenants.** The active account lives on the session row and every query helper takes accountId first. Private or cookie-carrying responses are private, no-store; public pages send Vary: Cookie.
- **Production.** Deploy, release, tag or change a live database only when Dustin tells you to; otherwise a merge deploys. Back up and restore D1 only with d1-dump.

## Commands

- `npm run check:all` before a push. Public repo: never commit real merchant data.
- `RULES.md n.n` in an old comment points to `foxhound/RULES-INDEX.md` in Capsid.
