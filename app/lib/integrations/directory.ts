// Everything that connects to Foxhound, once, for /integrations. A tool its store is still reviewing is named and marked,
// with no link until the store has approved it (LISTED for the ones merchants add from Settings).
import { STRIPE_APP_LISTING_URL } from "~/lib/constants";
import { LISTED } from "~/lib/integrations/listed";

export const INTEGRATIONS_PATH = "/integrations";

export interface Integration {
  name: string;
  /** The guide or page about it, else its store listing. None: its store is still reviewing it. */
  to?: string;
  description: string;
}

export const INTEGRATION_GROUPS: { heading: string; items: Integration[] }[] = [
  {
    heading: "Stripe and Browsers",
    items: [
      {
        name: "Stripe App",
        to: STRIPE_APP_LISTING_URL,
        description: "Install Foxhound from the Stripe App Marketplace and use it inside Stripe.",
      },
      {
        name: "Chrome extension",
        to: "/tools/dispute-evidence-extension",
        description: "Capture the pages that support a dispute and put them in one PDF.",
      },
      {
        name: "Firefox add-on",
        description: "The Chrome extension, for Firefox.",
      },
    ],
  },
  {
    heading: "AI Apps",
    items: [
      {
        name: "Claude and other AI apps",
        to: "/docs/platform#connecting-an-agent",
        description: "Ask about failed payments and disputes from any app that supports MCP.",
      },
      {
        name: "Grok Bot",
        to: "/tools/grok-bot",
        description: "Paste a dispute or a declined payment and the bot says what to do.",
      },
      {
        name: "Grok plugin",
        description: "Ask Grok about failed payments and disputes.",
      },
    ],
  },
  {
    heading: "Team and Developer Tools",
    items: [
      {
        name: "Slack",
        to: LISTED.slack ? "/docs/slack" : undefined,
        description: "Post failed payments and disputes to a channel, and search with /foxhound.",
      },
      {
        name: "Webhooks and API",
        to: "/docs/integrations",
        description: "Send events to your own tools and look up a customer by email.",
      },
      {
        name: "EmDash plugin",
        to: "https://plugins.emdashcms.com/plugins/@foxhoundapp.com/foxhound",
        description: "See failed payments and disputes in the admin of an EmDash site.",
      },
    ],
  },
  {
    heading: "Stores and Help Desks",
    items: [
      {
        name: "WooCommerce",
        description:
          "Send shoppers back to your store to pay, and stop reminders once the payment goes through.",
      },
      {
        name: "Zendesk",
        to: LISTED.zendesk ? "/docs/helpdesks" : undefined,
        description: "See failed payments and disputes for a customer next to the ticket.",
      },
      {
        name: "Intercom",
        to: LISTED.intercom ? "/docs/helpdesks" : undefined,
        description: "See failed payments and disputes for a customer in the Intercom inbox.",
      },
    ],
  },
];
