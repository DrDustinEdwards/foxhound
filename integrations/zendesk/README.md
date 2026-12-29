# Foxhound for Zendesk

A card in the ticket sidebar: the requester's failed payments, disputes, and expiring card, from the Worker's
`GET /api/v1/customers` with an integration key. Zendesk's proxy holds the key, so no agent sees it.

- `test/zendesk-browser.test.ts` runs the app in Chromium against the real API code.
- To package it, zip this folder's contents without this file.

## Publish

1. Register Foxing LLC in the [Marketplace portal](https://apps.zendesk.com) and ask for a
   [sponsored test account](https://developer.zendesk.com/documentation/api-basics/getting-started/getting-a-trial-or-sponsored-account-for-development/).
2. Upload the zip as a private app there and open a ticket whose requester has a failed payment.
3. [Submit it](https://developer.zendesk.com/documentation/marketplace/publishing-to-the-marketplace/submit-your-app/) with the
   privacy policy, https://foxhoundapp.com/privacy.
4. Once it is approved, set `LISTED.zendesk` in `app/lib/integrations/listed.ts`.
