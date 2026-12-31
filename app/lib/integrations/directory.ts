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
    heading: "Stripe and Your Browser",
    items: [
      {
        name: "Stripe App",
        to: STRIPE_APP_LISTING_URL,
        description: "Install Foxhound from the Stripe App Marketplace and use it inside Stripe.",
      },
      {
        name: "Chrome Extension",
        to: "/tools/dispute-evidence-extension",
        description: "Capture the pages that support a dispute and put them in one PDF.",
      },
      {
        name: "Firefox Add-On",
        description: "The same dispute evidence capture, in Firefox.",
      },
    ],
  },
  {
    heading: "Stores and Helpdesks",
    items: [
      {
        name: "WooCommerce",
        description: "Send shoppers back to your store to pay, and stop reminders once they have.",
      },
      {
        name: "Zendesk",
        to: LISTED.zendesk ? "/docs/helpdesks" : undefined,
        description: "See the failed payments and disputes of a customer beside their ticket.",
      },
      {
        name: "Intercom",
        to: LISTED.intercom ? "/docs/helpdesks" : undefined,
        description: "See the failed payments and disputes of a customer in the inbox.",
      },
    ],
  },
  {
    heading: "Team Tools and Your Own Code",
    items: [
      {
        name: "Slack",
        to: LISTED.slack ? "/docs/slack" : undefined,
        description: "Payments and disputes in a channel, and lookups with /foxhound.",
      },
      {
        name: "Webhooks and API",
        to: "/docs/integrations",
        description: "Send events to your own tools, and look up a customer by email.",
      },
      {
        name: "EmDash Plugin",
        to: "https://plugins.emdashcms.com/plugins/@foxhoundapp.com/foxhound",
        description: "See disputes and failed payments in the admin of an EmDash site.",
      },
    ],
  },
  {
    heading: "AI Apps and Bots",
    items: [
      {
        name: "Claude and Other AI Apps",
        to: "/docs/platform#connecting-an-agent",
        description: "Ask about your payments and disputes from an app that speaks MCP.",
      },
      {
        name: "Dispute Bot for Grok Bot",
        to: "/tools/grok-bot",
        description: "Paste a dispute or a declined payment and the bot says what to do.",
      },
      {
        name: "Grok Plugin",
        description: "Ask Grok about your failed payments and disputes.",
      },
    ],
  },
];
