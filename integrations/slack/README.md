# Foxhound for Slack

`manifest.json` is the whole Slack side. The Worker's is `app/lib/integrations/oauth.server.ts` (Add to Slack),
`slack.server.ts` (the command and the uninstall event), and `slack-message.ts`, `slack-post.server.ts`, and
`deliver.server.ts` (the messages). The line in a message is a picture from `/line/...` (`progress-line.ts`).

## Set up

1. At https://api.slack.com/apps, choose Create New App, From a manifest, and paste `manifest.json`.
2. Under Basic Information, copy the client ID, client secret, and signing secret into the Worker's secrets
   `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, and `SLACK_SIGNING_SECRET`. The button appears in Settings, Integrations.
3. Once the Worker is deployed with them, choose Verify beside the event address, and add the icon,
   https://foxhoundapp.com/icon-512.png.
4. Under Manage Distribution, turn on public distribution. Any workspace can then add it from Foxhound.
5. Slack's Marketplace takes the app only once ten workspaces, or twenty people a month, use it
   ([guidelines](https://docs.slack.dev/slack-marketplace/slack-marketplace-app-guidelines-and-requirements)). Its landing
   page is https://foxhoundapp.com/docs/slack and its direct install address is
   https://foxhoundapp.com/settings/integrations/slack. Its pictures are `store/screenshot-1.png` to `3`:
   sample payments, drawn by Slack's Block Kit Builder with our own line pictures.
