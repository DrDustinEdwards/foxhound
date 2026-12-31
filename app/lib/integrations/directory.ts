// Everything public that connects to Foxhound, once: the /integrations page lists all of it, and the footer the rows
// that carry a `footer` name. A tool its store has not approved yet is left out (LISTED).
import { STRIPE_APP_LISTING_URL } from "~/lib/constants";
import { LISTED } from "~/lib/integrations/listed";

export const INTEGRATIONS_PATH = "/integrations";
export const EMDASH_PLUGIN_URL = "https://plugins.emdashcms.com/plugins/@foxhoundapp.com/foxhound";

export interface Integration {
  name: string;
  /** Where the row goes: the guide or page about it, else its store listing. */
  to: string;
  description: string;
  /** Its name in the footer. Left out, it is on /integrations only. */
  footer?: string;
}

export const INTEGRATION_GROUPS: { heading: string; items: Integration[] }[] = [
  {
    heading: "Stripe and Your Browser",
    items: [
      {
        name: "Stripe App",
        to: STRIPE_APP_LISTING_URL,
        description: "Install Foxhound from the Stripe App Marketplace and use it inside Stripe.",
        footer: "Stripe App",
      },
      {
        name: "Chrome Extension",
        to: "/tools/dispute-evidence-extension",
        description: "Capture the pages that support a dispute and put them in one PDF.",
        footer: "Chrome extension",
      },
    ],
  },
  {
    heading: "Team Tools and Your Own Code",
    items: [
      ...(LISTED.slack
        ? [
            {
              name: "Slack",
              to: "/docs/slack",
              description:
                "Failed payments, recoveries, and disputes in a channel, and lookups with /foxhound.",
              footer: "Slack",
            },
          ]
        : []),
      {
        name: "Webhooks and API",
        to: "/docs/integrations",
        description: "Send events to your own tools, and look up a customer by email.",
        footer: "Webhooks and API",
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
        footer: "Claude and AI apps",
      },
      {
        name: "Dispute Bot for Grok Bot",
        to: "/tools/grok-bot",
        description: "Paste a dispute or a declined payment and the bot says what to do.",
        footer: "Grok Bot",
      },
    ],
  },
  {
    heading: "Your Website",
    items: [
      {
        name: "EmDash Plugin",
        to: EMDASH_PLUGIN_URL,
        description:
          "See disputes, failed payments, and recoveries in the admin of an EmDash site.",
      },
    ],
  },
];

export const INTEGRATIONS = INTEGRATION_GROUPS.flatMap((group) => group.items);
