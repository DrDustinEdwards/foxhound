# Foxhound for Intercom

An inbox card: the open conversation's customer, with their failed payments, disputes, and expiring card. It is all in the
Worker (`app/lib/integrations/intercom.server.ts` and `oauth.server.ts`); Intercom's side is settings.

## Set up

1. At https://app.intercom.com/a/apps/_/developer-hub, choose New app.
2. Authentication: use OAuth, with the redirect URL
   `https://foxhoundapp.com/settings/integrations/intercom/callback`. Untick every permission it lets you: only "Read one admin"
   is used, and Canvas Kit adds its own.
3. Canvas Kit, For teammates: turn on the inbox, with the initialize URL `https://foxhoundapp.com/api/tools/intercom/card`.
4. Uninstall URL: `https://foxhoundapp.com/api/tools/intercom/uninstalled`.
5. Copy the client ID and secret into the Worker's secrets `INTERCOM_CLIENT_ID` and `INTERCOM_CLIENT_SECRET`.
6. [Submit it](https://developers.intercom.com/docs/publish-to-the-app-store/review-publish-your-app) with a video of
   connecting at https://foxhoundapp.com/settings/integrations/intercom, the card, and removing it. The listing's
   installation address is the same.
7. Once it is approved, set `LISTED.intercom` in `app/lib/integrations/listed.ts`.
