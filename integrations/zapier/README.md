# Foxhound for Zapier

Eight triggers and one search, on the Worker's `/api/v1` (`app/lib/integrations/api.server.ts`) with an integration key.
A trigger adds a webhook when a Zap is turned on and removes it when it is turned off.

- `npm ci`, then `npm run zapier validate` and `npm run zapier build` run Zapier's own checks and build what `push`
  uploads. CI runs all three when this folder changes. The tool is not a dependency: with it in `node_modules`, its build
  opens more files than the system allows.
- `.zapierapprc` adds files that two dependencies load through `exports` and Zapier's build does not find by itself.
- `test/zapier.test.ts` in the main app runs every trigger and the search against the real API code.
- To try a copy against another server, set `FOXHOUND_ORIGIN`.

## Publish

Dustin's Zapier account does this: `npm run zapier login`, `npm run zapier register "Foxhound"`, then
`npm run zapier push`. Zapier asks for one live Zap with a successful run for each trigger and search before review, and a
Foxhound test account for integration-testing@zapier.com, and an admin on the integration's team with an email address
at foxhoundapp.com
([requirements](https://docs.zapier.com/platform/publish/integration-publishing-requirements)).
