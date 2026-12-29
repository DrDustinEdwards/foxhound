# Foxhound for EmDash

A page and a dashboard widget in an [EmDash](https://docs.emdashcms.com) site's admin: disputes, and the newest failed
payments with what was recovered. It reads the Worker's `/api/v1` with an integration key, which EmDash keeps encrypted.
EmDash gives a plugin no word of a store's orders, so it cannot do what the WooCommerce plugin does there.

- `test/emdash-plugin.test.ts` runs it against the real API code.
- `npx @emdash-cms/plugin-cli@0.13.9 validate` checks the manifest, and `bundle` in its place builds what is published.
- To see it in a site, follow [Your first plugin](https://docs.emdashcms.com/plugins/creating-plugins/your-first-plugin/).

## Publish

1. Make an [Atmosphere account](https://atmosphereaccount.com) for Foxing LLC (a Bluesky account is one) and set its handle
   to foxhoundapp.com, or put its DID in `publisher` in `emdash-plugin.jsonc`.
2. `npx @emdash-cms/plugin-cli@0.13.9 login foxhoundapp.com`
3. `npx @emdash-cms/plugin-cli@0.13.9 publish`

EmDash's registry checks it before it is listed; `publish` prints the command that shows those checks. Publish it only after
the API it reads is live.

This file is not named README because EmDash packs a README into what users see.
