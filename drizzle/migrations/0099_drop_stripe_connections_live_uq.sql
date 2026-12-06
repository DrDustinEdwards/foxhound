-- contract: drops stripe_connections_live_stripe_account_uq (0020), unique on stripe_user_id alone for connected rows. 0094's per-mode index (stripe_user_id, livemode) replaces it; while the old one stays, a live row and a sandbox row for the same Stripe account cannot coexist. Hand-run, before the first sandbox install.
DROP INDEX `stripe_connections_live_stripe_account_uq`;
