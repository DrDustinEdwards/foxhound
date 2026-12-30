# Data layer (Drizzle + D1)

The Foxhound data layer: Drizzle schema, D1 migrations and query helpers. Design is
governed by `SCHEMA.md` in Capsid (namespace `foxhound`).

## Layout

| Path                    | What                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app/db/schema/`        | The Drizzle SQLite schema, one file per area (59 tables; Better Auth's 6 more are in `app/db/auth-schema.ts`, 65 in all). Single source of table definitions. |
| `app/db/client.ts`      | `getDb(env)` -> typed Drizzle client bound to the `DB` D1 binding.                                                                                            |
| `app/db/scope.ts`       | Account-scoping helpers (`byAccount`, `byAccountActive`).                                                                                                     |
| `app/db/billable.ts`    | THE billable-recovery predicate (`getBillableRecoveries`). No phase reimplements it.                                                                          |
| `app/db/money-write.ts` | Money-write type contract, committed through the per-account DO.                                                                                              |
| `app/db/index.ts`       | Data-layer entry point; import from `~/db`.                                                                                                                   |
| `app/lib/constants.ts`  | Centralized fees, maturity window, canon enum value sets.                                                                                                     |
| `drizzle.config.ts`     | drizzle-kit config (generate only).                                                                                                                           |
| `drizzle/migrations/`   | Generated SQL migrations + drizzle meta. Applied by cf.                                                                                                       |

## Conventions (SCHEMA.md)

- ids: `text` uuid string, app-generated via `crypto.randomUUID()`.
- timestamps: `integer` epoch **milliseconds** (`mode: 'timestamp_ms'`).
- booleans: `integer` 0/1 (`mode: 'boolean'`).
- json / arrays: `text` (`mode: 'json'`).
- money: `integer` cents, always paired with a `currency` column in the same row.
- enums: CHECK constraints only for the four canon-defined enums (attribution_kind,
  dispute state, billing line-item type, engagement event type). Legacy text columns
  whose value sets were not probed stay plain `text`.
- Every tenant table has `account_id` + an index.

## Event triggers

`0121_integrations.sql` puts triggers on `failed_payments`, `recovered_payments`, `email_sends`, `disputes`,
`expiring_card_alerts`, and `win_back_sequences`. They write `account_events` for connected tools (`app/lib/integrations/`),
and a trigger on `account_events` queues each event's deliveries.
drizzle-kit does not know about them: a migration that rebuilds one of these tables drops its triggers and must create
them again. `test/integrations-events.test.ts` fires every one.

## Migrations

Migrations are Drizzle-generated and applied with cf (which tracks applied
state in a `d1_migrations` table; `migrations_dir` is set per-database in
`cloudflare.config.ts`).

```bash
# 1. regenerate after any app/db/schema/ change
npm run db:generate

# 2. apply (idempotent; cf skips already-applied migrations)
npm run db:migrate                        # LOCAL database only. Safe default.
npm run db:migrate -- --remote-confirm    # REMOTE, i.e. PRODUCTION. Deliberate.
```

Corrected 2026-08-11. This section previously named `db:migrate:staging` and
`db:migrate:production`, and passed `--env staging` / `--env production`.
**Neither script exists, and neither `--env` does either**: `cloudflare.config.ts`
declares a single environment with no `env.*` blocks. Following the old
instructions produced a script-not-found error, and the natural recovery was to
reach for the one script that did exist, which was an unguarded `--remote`
against live data.

**Read this before running the remote form.** The database bound as `DB` is
named `foxhound` and **is the production database**. The single-environment
`cloudflare.config.ts` binds it to the Worker serving foxhoundapp.com. Since ruling 301
the name simply matches the thing: there is no leftover label to read past and no
second database to confuse it with. Every `--remote` command naming `foxhound`
writes to production.

`npm run db:migrate` therefore defaults to the local database and refuses the
remote one unless you pass `--remote-confirm`. See devkit's `devkit-db-migrate`.
CI applies migrations after `verify` and before the deploy, so schema always
precedes code, with devkit's `devkit-migrations --apply`: it applies only the
pending migrations that add, and refuses a drop, rename or row delete (a table
recreate included) with the command to run it by hand.

Migration `0001` (post-review hardening) adds the win_back_steps account index
and `currency` columns to `accounts` and `customer_context`; it is purely
additive.

Verified on apply: all tables/indexes present; CHECK constraints reject bad values
(`engagement_events_type_ck`); the billing line-item unique keys reject a second
line item per recovery/dispute (structural no-double-billing); FKs are declared and
**enforced** by D1.

## Binding and environment facts

- Code binding: `DB`.
- D1 databases: `foxhound` (`3ad240ed-de30-4684-a181-1da33ea08b65`), the live
  one. Every earlier database is GONE, measured unreachable by id 2026-08-15
  (see the D1 comment in `cloudflare.config.ts`): `foxhound-production`
  (`7469d599-8556-4958-aad2-39bddf79b4de`, the pre-rename copy, deleted under
  ruling 303), `foxhound-staging` (`4aa23f57-244e-4e24-850c-66486e7ba92d`) and an
  old empty `foxhound-production` (`ae406c63-ede5-4031-b5fc-2e821565ac19`).
  **This list was garbled between 299 and 301 and is repaired here rather than
  patched again:** 299's sweep replaced the string `foxhound-staging` in this doc
  without noticing that a DIFFERENT database already carried the name it replaced
  it with, so the doc briefly asserted that the live database was also bound
  nowhere.
- **`foxhound` is the live production database.** It is the only D1 bound
  in `cloudflare.config.ts`, which declares a single environment, and that Worker
  serves foxhoundapp.com. The name no longer needs reading past: the inversion
  this section used to warn about is what ruling 301 removed. Treat the
  truth.

## Better Auth tables

`user`, `session`, `account` (singular), `verification`, `passkey` and
`rate_limit` are generated by Better Auth into `app/db/auth-schema.ts`
(`npm run auth:generate`, then fold the repeated columns back into the file's
column builders, as its header says), exported from `app/db/index.ts` and included
in `drizzle.config.ts`, so migrations cover them. `account_members.user_id` and
`admin_audit_log.target_user_id` are soft references to `user.id` (stored as `text`, no enforced FK). Our business
`accounts` (plural) + `account_members` are separate from Better Auth's singular
`account` and do not collide.
