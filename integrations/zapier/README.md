# Foxhound for Zapier

Eight triggers and one search, on the Worker's `/api/v1` (`app/lib/integrations/api.server.ts`) with an integration key.
A trigger adds a webhook when a Zap is turned on and removes it when it is turned off.

- `npm ci`, then `npm run validate` runs Zapier's own checks. CI runs both when this folder changes.
- `test/zapier.test.ts` in the main app runs every trigger and the search against the real API code.
- To try a copy against another server, set `FOXHOUND_ORIGIN`.

## Publish

Dustin's Zapier account does this: `npx zapier-platform login`, `npx zapier-platform register "Foxhound"`, then
`npx zapier-platform push`. Zapier asks for one live Zap with a successful run for each trigger and search before review, and a
Foxhound test account for integration-testing@zapier.com
([requirements](https://docs.zapier.com/platform/publish/integration-publishing-requirements)).
